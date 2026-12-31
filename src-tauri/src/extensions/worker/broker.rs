//! The worker requests a URL over its private channel. DNS, TLS and bytes
//! stay with the host. The first source contract exposes public HTTPS GET.
use super::{limits, Fault};
use crate::extensions::plugin::MediaDelivery;
use reqwest::{header, redirect, Client, Url};
use std::{
    collections::{BTreeMap, BTreeSet},
    net::{IpAddr, SocketAddr},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tokio::{net::lookup_host, time::timeout};

const CLIENT_NAME: &str = concat!(
    "NanoMusic/",
    env!("CARGO_PKG_VERSION"),
    " (https://github.com/Maxwellsonleison/NanoMusic)"
);
static RETRY_AFTER: LazyLock<Mutex<BTreeMap<String, Instant>>> = LazyLock::new(Mutex::default);
static DOH_CACHE: LazyLock<Mutex<BTreeMap<String, (Instant, Vec<SocketAddr>)>>> =
    LazyLock::new(Mutex::default);

fn allow_request(host: &str) -> Result<(), Fault> {
    let now = Instant::now();
    let mut backoff = RETRY_AFTER.lock().map_err(|_| Fault::SourceUnavailable)?;
    backoff.retain(|_, until| *until > now);
    if backoff.contains_key(host) {
        return Err(Fault::SourceUnavailable);
    }
    Ok(())
}

fn remember_retry(host: &str, retry_after: Option<&header::HeaderValue>) {
    let seconds = retry_after
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(60);
    if let Ok(mut backoff) = RETRY_AFTER.lock() {
        if backoff.len() < 1024 || backoff.contains_key(host) {
            let deadline = Instant::now() + Duration::from_secs(seconds.clamp(1, 7 * 24 * 3600));
            let existing = backoff.entry(host.into()).or_insert(deadline);
            *existing = (*existing).max(deadline);
        }
    }
}

#[derive(Clone)]
pub struct NetworkGrant {
    domains: BTreeSet<String>,
    media_delivery: Vec<MediaDelivery>,
}

#[derive(Clone, Copy)]
enum RequestKind<'a> {
    Source,
    Redirect,
    Media(Option<MediaResume<'a>>),
}

#[derive(Clone, Copy)]
pub(crate) struct MediaResume<'a> {
    pub offset: u64,
    pub etag: &'a str,
    pub resource: &'a str,
}

pub(crate) fn media_resource_id(url: &Url) -> String {
    blake3::hash(format!("{}{}", url.origin().ascii_serialization(), url.path()).as_bytes())
        .to_hex()
        .to_string()
}

impl NetworkGrant {
    pub fn exact_domains(domains: impl IntoIterator<Item = String>) -> Result<Self, Fault> {
        let mut approved = BTreeSet::new();
        for domain in domains {
            if approved.len() >= 32 || !is_domain(&domain) {
                return Err(Fault::PermissionDenied);
            }
            approved.insert(domain);
        }
        if approved.is_empty() {
            return Err(Fault::PermissionDenied);
        }
        Ok(Self {
            domains: approved,
            media_delivery: Vec::new(),
        })
    }

    pub(crate) fn valid_media_delivery(rules: &[MediaDelivery]) -> bool {
        let mut domains = BTreeSet::new();
        rules.len() <= 8
            && rules.iter().all(|rule| {
                is_domain(&rule.domain)
                    && psl::domain_str(&rule.domain) == Some(rule.domain.as_str())
                    && domains.insert(&rule.domain)
                    && Url::parse(&rule.referer_origin).is_ok_and(|origin| {
                        origin.scheme() == "https"
                            && origin.host_str().is_some_and(|host| {
                                is_domain(host) && rule.referer_origin == format!("https://{host}/")
                            })
                    })
            })
    }

    pub(crate) fn with_media_delivery(mut self, rules: Vec<MediaDelivery>) -> Result<Self, Fault> {
        if !Self::valid_media_delivery(&rules) {
            return Err(Fault::PermissionDenied);
        }
        self.media_delivery = rules;
        Ok(self)
    }

    fn target<'url>(
        &self,
        url: &'url Url,
        kind: RequestKind<'_>,
    ) -> Result<(&'url str, Option<&str>), Fault> {
        let host = url.host_str().ok_or(Fault::PermissionDenied)?;
        if url.scheme() != "https"
            || url.port_or_known_default() != Some(443)
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || !is_domain(host)
        {
            return Err(Fault::PermissionDenied);
        }
        let referer = if matches!(kind, RequestKind::Media(_)) {
            self.media_delivery.iter().find_map(|rule| {
                (psl::domain_str(host) == Some(rule.domain.as_str()))
                    .then_some(rule.referer_origin.as_str())
            })
        } else {
            None
        };
        if !self.domains.contains(host) && referer.is_none() {
            return Err(Fault::PermissionDenied);
        }
        Ok((host, referer))
    }

    fn parse_url(url: &str) -> Result<Url, Fault> {
        if url.len() > limits().network_url_bytes {
            return Err(Fault::ResourceLimit);
        }
        Url::parse(url).map_err(|_| Fault::PermissionDenied)
    }

    pub(crate) fn validate_media_url(&self, url: &str) -> Result<(), Fault> {
        self.target(&Self::parse_url(url)?, RequestKind::Media(None))?;
        Ok(())
    }

    pub async fn get(&self, url: &str) -> Result<Vec<u8>, Fault> {
        let deadline = Duration::from_secs(limits().network_get_secs);
        timeout(deadline, async {
            let mut response = self.response(url, RequestKind::Source, deadline).await?;
            if matches!(response.status().as_u16(), 401 | 403) {
                return Err(Fault::AuthRequired);
            }
            if !response.status().is_success() {
                return Err(Fault::SourceUnavailable);
            }
            let max = limits().content_bytes;
            if response
                .content_length()
                .is_some_and(|size| size > max as u64)
            {
                return Err(Fault::ResourceLimit);
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| Fault::SourceUnavailable)?
            {
                if chunk.len() > max - bytes.len() {
                    return Err(Fault::ResourceLimit);
                }
                bytes.extend_from_slice(&chunk);
            }
            std::str::from_utf8(&bytes).map_err(|_| Fault::InvalidResult)?;
            Ok(bytes)
        })
        .await
        .map_err(|_| Fault::SourceUnavailable)?
    }

    pub async fn redirect(&self, url: &str) -> Result<Vec<u8>, Fault> {
        let deadline = Duration::from_secs(limits().network_get_secs);
        timeout(deadline, async {
            let response = self.response(url, RequestKind::Redirect, deadline).await?;
            if matches!(response.status().as_u16(), 401 | 403) {
                return Err(Fault::AuthRequired);
            }
            let target = redirect_target(&response)
                .map_err(|fault| match fault {
                    Fault::PermissionDenied => Fault::SourceUnavailable,
                    other => other,
                })?
                .ok_or(Fault::SourceUnavailable)?;
            // A remote shortener can send users to unsupported destinations.
            // Keep the target private and treat that as an unavailable link.
            self.target(&target, RequestKind::Redirect)
                .map_err(|_| Fault::SourceUnavailable)?;
            Ok(target.as_str().as_bytes().to_vec())
        })
        .await
        .map_err(|_| Fault::SourceUnavailable)?
    }

    pub(crate) async fn media(
        &self,
        url: &str,
        resume: Option<MediaResume<'_>>,
    ) -> Result<reqwest::Response, Fault> {
        timeout(
            Duration::from_secs(limits().download_connect_secs),
            self.response(
                url,
                RequestKind::Media(resume),
                Duration::from_secs(limits().download_idle_secs),
            ),
        )
        .await
        .map_err(|_| Fault::SourceUnavailable)?
    }

    async fn response(
        &self,
        url: &str,
        kind: RequestKind<'_>,
        idle: Duration,
    ) -> Result<reqwest::Response, Fault> {
        let mut url = Self::parse_url(url)?;
        let max_redirects = limits().network_redirects;
        for hop in 0..=max_redirects {
            let (host, referer) = self.target(&url, kind)?;
            allow_request(host)?;
            let addresses = resolve_pinned_addresses(host).await?;
            let client = Client::builder()
                .no_proxy()
                .user_agent(CLIENT_NAME)
                .read_timeout(idle)
                .redirect(redirect::Policy::none())
                .resolve_to_addrs(host, &addresses)
                .build()
                .map_err(|_| Fault::SourceUnavailable)?;
            let mut request = if matches!(kind, RequestKind::Redirect) {
                client.head(url.clone())
            } else {
                client.get(url.clone())
            }
            .header(header::ACCEPT_ENCODING, "identity");
            if let Some(referer) = referer {
                request = request.header(header::REFERER, referer);
            }
            if let RequestKind::Media(Some(resume)) = kind {
                // Only the previously validated resource receives its validator.
                if resume.resource == media_resource_id(&url) {
                    request = request
                        .header(header::RANGE, format!("bytes={}-", resume.offset))
                        .header(header::IF_RANGE, resume.etag);
                }
            }
            let response = request.send().await.map_err(|_| Fault::SourceUnavailable)?;
            if !response
                .remote_addr()
                .is_some_and(|address| addresses.contains(&address))
            {
                return Err(Fault::PermissionDenied);
            }
            if response.status().as_u16() == 429 {
                remember_retry(host, response.headers().get(header::RETRY_AFTER));
                return Err(Fault::SourceUnavailable);
            }
            if matches!(kind, RequestKind::Redirect) {
                return Ok(response);
            }
            if let Some(next) = redirect_target(&response)? {
                if hop == max_redirects {
                    return Err(Fault::SourceUnavailable);
                }
                url = next;
                continue;
            }
            if response
                .headers()
                .get_all(header::CONTENT_ENCODING)
                .iter()
                .any(|value| value != "identity")
            {
                return Err(Fault::InvalidResult);
            }
            return Ok(response);
        }
        Err(Fault::SourceUnavailable)
    }
}

fn redirect_target(response: &reqwest::Response) -> Result<Option<Url>, Fault> {
    if !matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
        return Ok(None);
    }
    let location = response
        .headers()
        .get(header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .ok_or(Fault::SourceUnavailable)?;
    let target = response
        .url()
        .join(location)
        .map_err(|_| Fault::PermissionDenied)?;
    if target.as_str().len() > limits().network_url_bytes {
        return Err(Fault::ResourceLimit);
    }
    Ok(Some(target))
}

fn is_domain(host: &str) -> bool {
    host.len() <= 253
        && host.contains('.')
        && host.parse::<IpAddr>().is_err()
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        })
        && host
            .rsplit('.')
            .next()
            .is_some_and(|last| last.bytes().any(|byte| byte.is_ascii_lowercase()))
}

fn is_fake_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => matches!(v4.octets(), [198, 18 | 19, _, _]),
        IpAddr::V6(v6) => {
            let [a, b, ..] = v6.segments();
            (a == 0x2001 && b == 0x0002) || (a == 0xfc00 && b < 0x4000)
        }
    }
}

async fn doh_lookup(host: &str) -> Result<Vec<SocketAddr>, Fault> {
    let now = Instant::now();
    if let Ok(mut cache) = DOH_CACHE.lock() {
        cache.retain(|_, (expires, _)| *expires > now);
        if let Some((_, cached)) = cache.get(host) {
            return Ok(cached.clone());
        }
    }
    let client = Client::builder()
        .no_proxy()
        .user_agent(CLIENT_NAME)
        .timeout(Duration::from_secs(5))
        .redirect(redirect::Policy::none())
        .build()
        .map_err(|_| Fault::SourceUnavailable)?;
    let endpoints = [
        format!("https://223.5.5.5/resolve?name={host}&type=A"),
        format!("https://1.1.1.1/dns-query?name={host}&type=A"),
    ];
    for endpoint in endpoints {
        let Ok(response) = client
            .get(&endpoint)
            .header(header::ACCEPT, "application/dns-json")
            .send()
            .await
        else {
            continue;
        };
        if !response.status().is_success() {
            continue;
        }
        let Ok(body) = response.bytes().await else {
            continue;
        };
        if body.len() > 64 * 1024 {
            continue;
        }
        let Ok(json) = serde_json::from_slice::<serde_json::Value>(&body) else {
            continue;
        };
        let addrs: Vec<SocketAddr> = json
            .get("Answer")
            .and_then(|value| value.as_array())
            .into_iter()
            .flatten()
            .filter(|entry| entry.get("type").and_then(|v| v.as_u64()) == Some(1))
            .filter_map(|entry| entry.get("data").and_then(|v| v.as_str()))
            .filter_map(|ip| ip.parse::<std::net::Ipv4Addr>().ok())
            .map(|ip| SocketAddr::new(IpAddr::V4(ip), 443))
            .collect();
        if !addrs.is_empty() {
            if let Ok(mut cache) = DOH_CACHE.lock() {
                if cache.len() >= 128 && !cache.contains_key(host) {
                    cache.clear();
                }
                cache.insert(host.into(), (Instant::now() + Duration::from_secs(60), addrs.clone()));
            }
            return Ok(addrs);
        }
    }
    Err(Fault::SourceUnavailable)
}

async fn resolve_pinned_addresses(host: &str) -> Result<Vec<SocketAddr>, Fault> {
    let system_addrs: Vec<SocketAddr> = lookup_host((host, 443))
        .await
        .map_err(|_| Fault::SourceUnavailable)?
        .collect();
    if !system_addrs.is_empty()
        && system_addrs
            .iter()
            .all(|address| address.port() == 443 && is_fake_ip(address.ip()))
    {
        // OS DNS is intercepted by a TUN Fake-IP proxy (e.g. 198.18.x.x); resolve
        // authoritative public A records over DoH and still enforce pinned_addresses.
        let doh_addrs = doh_lookup(host).await?;
        return pinned_addresses(doh_addrs);
    }
    pinned_addresses(system_addrs)
}

fn pinned_addresses(
    addresses: impl IntoIterator<Item = SocketAddr>,
) -> Result<Vec<SocketAddr>, Fault> {
    let mut pinned = BTreeSet::new();
    // Some DNS providers synthesize benchmarking addresses for approved
    // hosts. Reject the entire answer. Only a pure placeholder answer is
    // temporary, never a mixed set or an unauthorized destination.
    let mut placeholder = false;
    for address in addresses {
        if address.port() != 443 {
            return Err(Fault::PermissionDenied);
        }
        let synthetic = match address.ip() {
            IpAddr::V4(ip) => matches!(ip.octets(), [198, 18 | 19, ..]),
            IpAddr::V6(ip) => matches!(ip.segments(), [0x2001, 2, 0, ..]),
        };
        if synthetic {
            placeholder = true;
        } else if public_ip(address.ip()) {
            pinned.insert(address);
        } else {
            return Err(Fault::PermissionDenied);
        }
        if placeholder && !pinned.is_empty() {
            return Err(Fault::PermissionDenied);
        }
        if pinned.len() > limits().network_dns_answers {
            return Err(Fault::ResourceLimit);
        }
    }
    if pinned.is_empty() {
        return Err(Fault::SourceUnavailable);
    }
    Ok(pinned.into_iter().collect())
}

fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !matches!(
                (a, b, c),
                (0 | 10 | 127 | 224..=255, _, _)
                    | (100, 64..=127, _)
                    | (169, 254, _)
                    | (172, 16..=31, _)
                    | (192, 0, 0 | 2)
                    | (192, 88, 99)
                    | (192, 168, _)
                    | (198, 18 | 19, _)
                    | (198, 51, 100)
                    | (203, 0, 113)
            )
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            // Permit global unicast, excluding transition, documentation and
            // special-purpose blocks rather than translating embedded IPv4.
            (0x2000..=0x3fff).contains(&a)
                && !(a == 0x2001 && (b < 0x0200 || b == 0x0db8))
                && !matches!(a, 0x2002 | 0x3fff)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grants_are_exact_and_https_only() {
        let grant = NetworkGrant::exact_domains(["lyrics.example.org".into()]).unwrap();
        assert!(grant
            .target(
                &Url::parse("https://lyrics.example.org/song").unwrap(),
                RequestKind::Source
            )
            .is_ok());
        for url in [
            "http://lyrics.example.org/song",
            "https://lyrics.example.org:444/song",
            "https://user@lyrics.example.org/song",
            "https://lyrics.example.org.evil.test/song",
            "https://lyrics.example.org./song",
            "https://127.0.0.1/song",
            "https://[::ffff:127.0.0.1]/song",
        ] {
            assert_eq!(
                grant.target(&Url::parse(url).unwrap(), RequestKind::Source),
                Err(Fault::PermissionDenied),
                "{url}"
            );
        }
    }

    #[test]
    fn cdn_permission_is_media_only_and_does_not_cross_site_boundaries() {
        let rule = MediaDelivery {
            domain: "example.co.uk".into(),
            referer_origin: "https://lookup.example.org/".into(),
        };
        let grant = NetworkGrant::exact_domains(["lookup.example.org".into()])
            .unwrap()
            .with_media_delivery(vec![rule.clone()])
            .unwrap();
        let cdn = Url::parse("https://node.example.co.uk/audio").unwrap();
        assert_eq!(
            grant.target(&cdn, RequestKind::Source),
            Err(Fault::PermissionDenied)
        );
        assert_eq!(
            grant.target(&cdn, RequestKind::Media(None)),
            Ok(("node.example.co.uk", Some("https://lookup.example.org/")))
        );
        let redirect = cdn.join("https://lookup.example.org/audio").unwrap();
        assert_eq!(
            grant.target(&redirect, RequestKind::Media(None)),
            Ok(("lookup.example.org", None))
        );
        for location in [
            "https://node.fake-example.co.uk/audio",
            "https://node.example.co.uk.evil.net/audio",
            "https://node.example.co.uk./audio",
            "https://node.example.co.uk:444/audio",
            "http://node.example.co.uk/audio",
        ] {
            assert_eq!(
                grant.validate_media_url(location),
                Err(Fault::PermissionDenied),
                "{location}"
            );
        }
        assert!(!NetworkGrant::valid_media_delivery(&[
            rule.clone(),
            rule.clone()
        ]));
        for domain in ["co.uk", "github.io", "*.example.co.uk", "127.0.0.1"] {
            assert!(!NetworkGrant::valid_media_delivery(&[MediaDelivery {
                domain: domain.into(),
                ..rule.clone()
            }]));
        }
        for origin in [
            "http://lookup.example.org/",
            "https://lookup.example.org/private",
            "https://lookup.example.org/?token=secret",
            "https://user@lookup.example.org/",
        ] {
            assert!(!NetworkGrant::valid_media_delivery(&[MediaDelivery {
                referer_origin: origin.into(),
                ..rule.clone()
            }]));
        }
    }

    #[test]
    fn synthetic_dns_never_connects_and_only_pure_placeholders_are_temporary() {
        let v4: SocketAddr = "198.18.0.91:443".parse().unwrap();
        let v6: SocketAddr = "[2001:2::58]:443".parse().unwrap();
        for answers in [
            vec![v4],
            vec![v6],
            vec![v4, v6],
            vec!["198.19.255.255:443".parse().unwrap()],
        ] {
            assert_eq!(pinned_addresses(answers), Err(Fault::SourceUnavailable));
        }
        for address in [
            "1.1.1.1:443",
            "127.0.0.1:443",
            "10.0.0.1:443",
            "169.254.169.254:443",
            "[2001:2:1::1]:443",
            "[::1]:443",
            "198.18.0.1:80",
        ] {
            let other: SocketAddr = address.parse().unwrap();
            for answers in [[v4, other], [other, v6]] {
                assert_eq!(pinned_addresses(answers), Err(Fault::PermissionDenied));
            }
        }
    }

    #[test]
    fn mixed_public_and_internal_dns_answers_are_rejected() {
        let public: SocketAddr = "1.1.1.1:443".parse().unwrap();
        assert_eq!(pinned_addresses([public]), Ok(vec![public]));
        for internal in [
            "127.0.0.1",
            "169.254.169.254",
            "100.100.100.200",
            "198.18.0.1",
            "::ffff:127.0.0.1",
            "fe80::1",
            "2002:7f00:1::",
        ] {
            let address = SocketAddr::new(internal.parse().unwrap(), 443);
            assert_eq!(
                pinned_addresses([public, address]),
                Err(Fault::PermissionDenied),
                "{internal}"
            );
        }
    }

    #[test]
    fn fake_ip_detection_matches_only_tun_synthetic_ranges() {
        for fake in ["198.18.0.70", "198.19.255.1", "2001:2::41", "fc00::1"] {
            assert!(is_fake_ip(fake.parse().unwrap()), "{fake}");
        }
        for non_fake in ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "1.1.1.1", "fe80::1"] {
            assert!(!is_fake_ip(non_fake.parse().unwrap()), "{non_fake}");
        }
    }
}
