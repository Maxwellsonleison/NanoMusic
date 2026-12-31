//! Fill gaps without writing audio files. A read before IO and a second read
//! under the writer lock keep delayed matches from undoing a user edit.
use super::*;
use lofty::tag::ItemKey;
use std::collections::BTreeMap;
use unicode_normalization::UnicodeNormalization;

pub(super) fn migrate(db: &mut Connection) -> rusqlite::Result<()> {
    let ready = |db: &Connection| {
        db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('library_tracks') WHERE name='metadata_details')",[], |r|r.get::<_,bool>(0))
    };
    if !ready(db)? {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if !ready(&tx)? {
            tx.execute_batch(
                "ALTER TABLE library_tracks ADD COLUMN metadata_details TEXT;
                ALTER TABLE library_tracks ADD COLUMN metadata_batch_ms INTEGER;
                CREATE TRIGGER metadata_replaced AFTER UPDATE OF file_size,file_modified_ms ON library_tracks
                WHEN (NEW.file_size IS NOT OLD.file_size OR NEW.file_modified_ms IS NOT OLD.file_modified_ms)
                  AND (NEW.title<>OLD.title OR NEW.artist<>OLD.artist) BEGIN
                    UPDATE library_tracks SET metadata_details=NULL, metadata_batch_ms=NULL,
                      metadata_lookup_attempted_ms=NULL, external_provider=NULL,
                      external_recording_id=NULL, external_release_id=NULL WHERE path=NEW.path;
                END;",
            )?;
        }
        tx.commit()?;
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Default)]
struct Track {
    title: String,
    artist: String,
    album: Option<String>,
    cover: Option<String>,
    duration: Option<i64>,
    provider: Option<String>,
    recording: Option<String>,
    release: Option<String>,
    details: BTreeMap<String, String>,
    size: Option<i64>,
    modified: Option<i64>,
    added: Option<i64>,
    attempt: Option<i64>,
    batch: Option<i64>,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Completion {
    pub metadata: bool,
    pub cover: bool,
    unresolved: bool,
    skipped: bool,
    network_error: bool,
}

fn load(db: &Connection, path: &str) -> Result<Option<Track>, String> {
    db.query_row(
        "SELECT title,artist,album,cover_path,duration_ms,external_provider,external_recording_id,
            external_release_id,metadata_details,file_size,file_modified_ms,added_at_ms,
            metadata_lookup_attempted_ms,metadata_batch_ms
         FROM library_tracks WHERE path=?1 AND media_kind='audio'",
        [path],
        |r| {
            let details = r
                .get::<_, Option<String>>(8)?
                .map(|s| {
                    serde_json::from_str(&s).map_err(|err| {
                        rusqlite::Error::FromSqlConversionFailure(
                            8,
                            rusqlite::types::Type::Text,
                            Box::new(err),
                        )
                    })
                })
                .transpose()?
                .unwrap_or_default();
            Ok(Track {
                title: r.get(0)?,
                artist: r.get(1)?,
                album: r.get(2)?,
                cover: r.get(3)?,
                duration: r.get(4)?,
                provider: r.get(5)?,
                recording: r.get(6)?,
                release: r.get(7)?,
                details,
                size: r.get(9)?,
                modified: r.get(10)?,
                added: r.get(11)?,
                attempt: r.get(12)?,
                batch: r.get(13)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

fn missing_title(s: &str) -> bool {
    matches!(
        s.trim().to_ascii_lowercase().as_str(),
        "" | "未知歌曲" | "unknown title"
    )
}
fn missing_artist(s: &str) -> bool {
    matches!(
        s.trim().to_ascii_lowercase().as_str(),
        "" | "未知艺术家" | "未知歌手" | "unknown artist"
    )
}
fn missing_album(s: &str) -> bool {
    matches!(
        s.trim().to_ascii_lowercase().as_str(),
        "" | "未知专辑" | "unknown album"
    )
}

fn missing(s: &str) -> bool {
    missing_title(s) || missing_artist(s) || missing_album(s)
}

fn key(s: &str) -> String {
    s.nfkc()
        .flat_map(char::to_lowercase)
        .filter(|c| !c.is_whitespace())
        .collect()
}

const MAX_BYTES: usize = 10 * 1024 * 1024;
fn image_ext(bytes: &[u8], reject_blank: bool) -> Option<&'static str> {
    use image::GenericImageView;
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return None;
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let ext = match reader.format()? {
        image::ImageFormat::Jpeg => "jpg",
        image::ImageFormat::Png => "png",
        image::ImageFormat::WebP => "webp",
        _ => return None,
    };
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().ok()?;
    // A provider may return a valid PNG containing only a white placeholder.
    // This check is only for new automatic cache entries, never user choices.
    if reject_blank
        && decoded.pixels().all(|(_, _, pixel)| {
            let [r, g, b, a] = pixel.0;
            a == 0 || [r, g, b] == [255, 255, 255]
        })
    {
        return None;
    }
    Some(ext)
}

// Automatic and explicitly picked artwork never share a writable cache key.
fn cache_image(root: &Path, bytes: &[u8], manual: bool) -> Result<String, String> {
    let ext = image_ext(bytes, !manual).ok_or("封面为空白、无效或超过大小限制")?;
    let prefix = if manual { "manual-online" } else { "matched" };
    let dest = root.join(format!("{prefix}-{}.{ext}", blake3::hash(bytes)));
    if fs::metadata(&dest).is_ok_and(|m| m.len() == bytes.len() as u64)
        && fs::read(&dest).is_ok_and(|data| data == bytes)
    {
        return Ok(normalized_path_string(&dest));
    }
    let mut nonce = [0; 12];
    getrandom::fill(&mut nonce).map_err(|e| e.to_string())?;
    let tmp = root.join(format!(".cover-{}.tmp", blake3::hash(&nonce)));
    let result = fs::write(&tmp, bytes).and_then(|_| fs::rename(&tmp, &dest));
    if let Err(e) = result {
        let _ = fs::remove_file(tmp);
        return Err(e.to_string());
    }
    Ok(normalized_path_string(&dest))
}

async fn fetch_cover(url: &str) -> Result<Vec<u8>, String> {
    let mut response = netease_client()?
        .get(url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    if response
        .content_length()
        .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return Err("封面超过大小限制".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err("封面超过大小限制".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

// Legacy online-* keys were also used by the manual picker. Treat them
// and all unrecognised artwork as protected even when the file is missing.
fn automatic(path: &str, cache: &Path) -> bool {
    let file = Path::new(path);
    if file.parent() != Some(cache) {
        return false;
    }
    let name = file
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    name.starts_with("matched-")
        || (name.len() == 16 && name.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn needs_cover(track: &Track, cache: &Path) -> bool {
    let Some(path) = track.cover.as_deref().filter(|p| !p.trim().is_empty()) else {
        return true;
    };
    if !automatic(path, cache) {
        return false;
    }
    match fs::metadata(path) {
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        Ok(m) if m.len() > MAX_BYTES as u64 => false,
        Ok(_) => fs::read(path).is_ok_and(|b| {
            matches!(
                image::guess_format(&b),
                Err(_)
                    | Ok(image::ImageFormat::Png
                        | image::ImageFormat::Jpeg
                        | image::ImageFormat::WebP)
            ) && image_ext(&b, false).is_none()
        }),
    }
}

fn same_file(path: &str, t: &Track) -> bool {
    fs::metadata(path).is_ok_and(|m| {
        m.is_file()
            && t.size.is_none_or(|s| s == m.len() as i64)
            && t.modified.is_none_or(|ms| ms == file_modified_ms(&m))
    })
}
fn album_art(db: &Connection, t: &Track, cache: &Path) -> Option<String> {
    let album = t.album.as_deref().filter(|s| !missing_album(s))?;
    if missing_artist(&t.artist) {
        return None;
    }
    let mut stmt = db
        .prepare(
            "SELECT DISTINCT cover_path FROM library_tracks WHERE artist=?1 AND album=?2
        AND media_kind='audio' AND cover_path IS NOT NULL",
        )
        .ok()?;
    let paths = stmt
        .query_map(params![t.artist, album], |r| r.get::<_, String>(0))
        .ok()?;
    let mut found: Option<Vec<u8>> = None;
    for p in paths.flatten().filter(|p| automatic(p, cache)) {
        if !fs::metadata(&p).is_ok_and(|m| m.len() <= MAX_BYTES as u64) {
            continue;
        }
        let Ok(bytes) = fs::read(p) else { continue };
        if image_ext(&bytes, true).is_none() {
            continue;
        }
        if found.as_ref().is_some_and(|b| *b != bytes) {
            return None;
        }
        found = Some(bytes);
    }
    cache_image(cache, &found?, false).ok()
}

fn read_tags(t: &mut Track, file: &lofty::file::TaggedFile, cache: &Path, mut want_cover: bool) {
    use ItemKey::*;
    if t.duration.unwrap_or(0) <= 0 {
        let ms = file.properties().duration().as_millis() as i64;
        if ms > 0 {
            t.duration = Some(ms)
        }
    }
    for tag in file.primary_tag().into_iter().chain(file.tags()) {
        let text = |k| tag.get_string(k).map(str::trim).filter(|v| !missing(v));
        if text(TrackArtist).is_some_and(|s| !missing_artist(&t.artist) && key(s) != key(&t.artist))
            || text(AlbumTitle).is_some_and(|s| {
                t.album
                    .as_deref()
                    .is_some_and(|v| !missing_album(v) && key(v) != key(s))
            })
            || text(TrackTitle).is_some_and(|s| !missing_title(&t.title) && key(s) != key(&t.title))
        {
            continue;
        }
        if missing_title(&t.title) {
            if let Some(s) = text(TrackTitle) {
                t.title = s.to_owned()
            }
        }
        if missing_artist(&t.artist) {
            if let Some(s) = text(TrackArtist) {
                t.artist = s.to_owned()
            }
        }
        if t.album.as_deref().is_none_or(missing_album) {
            if let Some(s) = text(AlbumTitle) {
                t.album = Some(s.to_owned())
            }
        }
        for (name, k) in [
            ("genre", Genre),
            ("language", Language),
            ("composer", Composer),
            ("lyricist", Lyricist),
            ("arranger", Arranger),
            ("releaseDate", ReleaseDate),
            ("releaseDate", Year),
            ("recordingDate", RecordingDate),
            ("musicBrainzRecordingId", MusicBrainzRecordingId),
            ("musicBrainzReleaseId", MusicBrainzReleaseId),
        ] {
            if let Some(v) = text(k).filter(|v| v.len() <= 1024) {
                t.details
                    .entry(name.to_owned())
                    .or_insert_with(|| v.to_owned());
            }
        }
        if want_cover {
            if let Some(picture) = tag
                .get_picture_type(PictureType::CoverFront)
                .or_else(|| tag.pictures().first())
            {
                if let Ok(path) = cache_image(cache, picture.data(), false) {
                    t.cover = Some(path);
                    want_cover = false
                }
            }
        }
    }
}

// Use LRC headers only when the title and artist corroborate the file.
// A sidecar may have been paired by fuzzy filename or picked for a cover version.
fn lyric_headers(t: &mut Track, lrc: &str) {
    let header = |field: &str| {
        lrc.lines().take(24).find_map(|line| {
            let (k, v) = line
                .trim()
                .trim_start_matches('\u{feff}')
                .strip_prefix('[')?
                .strip_suffix(']')?
                .split_once(':')?;
            let v = v.trim();
            (k.eq_ignore_ascii_case(field) && v.len() <= 256 && !missing(v)).then_some(v)
        })
    };
    let (Some(title), Some(artist)) = (header("ti"), header("ar")) else {
        return;
    };
    let compound = key(&t.title) == key(&format!("{artist}-{title}"))
        || key(&t.title) == key(&format!("{title}-{artist}"));
    if missing_artist(&t.artist) && compound {
        t.artist = artist.to_owned();
    }
    if (compound || key(&t.title) == key(title))
        && key(&t.artist) == key(artist)
        && t.album.as_deref().is_none_or(missing_album)
    {
        t.album = header("al").map(str::to_owned).or_else(|| t.album.clone());
    }
}

fn local(db: &Connection, path: &str, old: &Track, cache: &Path) -> (Track, bool, bool) {
    let mut t = old.clone();
    let mut need = needs_cover(old, cache);
    let wanted = need;
    if let Ok(file) = Probe::open(path).and_then(Probe::read) {
        read_tags(&mut t, &file, cache, need);
        if need {
            need = needs_cover(&t, cache)
        }
    }
    if t.duration.unwrap_or(0) <= 0 {
        if let Some(ms) = m4a_duration::read(Path::new(path)) {
            t.duration = Some(ms as i64);
        }
    }
    if missing_artist(&t.artist) || t.album.as_deref().is_none_or(missing_album) {
        if let Ok(lrc) = db.query_row(
            "SELECT substr(lyric_cache,1,4096) FROM library_tracks WHERE path=?1",
            [path],
            |r| r.get::<_, String>(0),
        ) {
            lyric_headers(&mut t, &lrc);
        }
    }
    if need {
        if let Some(p) = album_art(db, &t, cache) {
            t.cover = Some(p);
            need = false
        }
    }
    let repaired = wanted && !need && old.cover == t.cover;
    (t, need, repaired)
}

fn store(
    db: &mut Connection,
    path: &str,
    old: &Track,
    t: &Track,
    mut outcome: Completion,
    cache: &Path,
) -> Result<Completion, String> {
    if t == old {
        return Ok(outcome);
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if load(&tx, path)?.as_ref() != Some(old)
        || !same_file(path, old)
        || old.title != t.title && !missing_title(&old.title)
        || old.artist != t.artist && !missing_artist(&old.artist)
        || old.album != t.album && old.album.as_deref().is_some_and(|s| !missing_album(s))
        || old.duration != t.duration && old.duration.unwrap_or(0) > 0
        || old.cover != t.cover && !needs_cover(old, cache)
    {
        return Ok(Completion {
            skipped: true,
            ..Default::default()
        });
    }
    let details = if t.details.is_empty() {
        None
    } else {
        Some(serde_json::to_string(&t.details).map_err(|e| e.to_string())?)
    };
    tx.execute(
        "UPDATE library_tracks SET title=?2,artist=?3,album=?4,duration_ms=?5,cover_path=?6,
        external_provider=?7,external_recording_id=?8,external_release_id=?9,metadata_details=?10,
        metadata_lookup_attempted_ms=?11,metadata_batch_ms=?12 WHERE path=?1",
        params![
            path,
            t.title,
            t.artist,
            t.album,
            t.duration,
            t.cover,
            t.provider,
            t.recording,
            t.release,
            details,
            t.attempt,
            t.batch
        ],
    )
    .map_err(|e| e.to_string())?;
    outcome.metadata = old.title != t.title
        || old.artist != t.artist
        || old.album != t.album
        || old.duration != t.duration
        || old.details != t.details
        || old.recording != t.recording
        || old.release != t.release;
    outcome.cover |= t.cover != old.cover;
    // Only fill holes in live history. Frozen annual_archives are never touched.
    if outcome.metadata || outcome.cover {
        tx.execute(
            "UPDATE history_tracks SET
            title=CASE WHEN title=?2 THEN ?3 ELSE title END,
            artist=CASE WHEN artist=?4 THEN ?5 ELSE artist END,
            album=CASE WHEN album IS ?6 THEN ?7 ELSE album END,
            cover_path=CASE WHEN cover_path IS NULL OR cover_path IS ?8 THEN ?9 ELSE cover_path END
            WHERE live_path=?1",
            params![
                path, old.title, t.title, old.artist, t.artist, old.album, t.album, old.cover,
                t.cover
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(outcome)
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Mode {
    Local,
    Online,
    Passive,
}

fn matches_track(t: &Track, c: &OnlineLyricCandidate) -> bool {
    if missing_title(&c.title)
        || missing_artist(&c.artist)
        || missing_album(&c.album)
        || c.id.is_empty()
    {
        return false;
    }
    if let Some(album) = t.album.as_deref().filter(|s| !missing_album(s)) {
        if key(album) != key(&c.album) {
            return false;
        }
    }
    let timed = match (t.duration, c.duration_ms) {
        (Some(a), Some(b)) if a > 0 && b > 0 => {
            if (a as u64).abs_diff(b) > 3000 {
                return false;
            }
            true
        }
        _ => false,
    };
    if c.source == "musicbrainz" {
        if t.recording
            .as_ref()
            .or(t.details.get("musicBrainzRecordingId"))
            .is_some_and(|id| id != &c.id)
            || t.release
                .as_ref()
                .or(t.details.get("musicBrainzReleaseId"))
                .is_some_and(|id| id != &c.cover_id)
        {
            return false;
        }
    }
    let artist_matches = key(&t.artist) == key(&c.artist);
    if artist_matches && key(&t.title) == key(&c.title) {
        return true;
    }
    // Compound filenames can have either order. Require a duration match
    // as well, including after an earlier pass recovered the artist.
    let title = key(&t.title);
    timed
        && (missing_artist(&t.artist) || artist_matches)
        && (title == key(&format!("{}-{}", c.artist, c.title))
            || title == key(&format!("{}-{}", c.title, c.artist)))
}

fn unique_match(
    t: &Track,
    candidates: Vec<OnlineLyricCandidate>,
) -> Result<Option<OnlineLyricCandidate>, ()> {
    let mut exact = candidates.into_iter().filter(|c| matches_track(t, c));
    let Some(first) = exact.next() else {
        return Ok(None);
    };
    if exact.any(|c| {
        c.id != first.id || c.cover_id != first.cover_id || key(&c.album) != key(&first.album)
    }) {
        return Err(());
    }
    Ok(Some(first))
}

async fn find_match(t: &Track, mode: Mode) -> Result<Option<OnlineLyricCandidate>, String> {
    if mode == Mode::Online {
        let terms = [
            t.artist.as_str(),
            t.title.as_str(),
            t.album.as_deref().unwrap_or_default(),
        ]
        .into_iter()
        .filter(|s| !missing(s))
        .collect::<Vec<_>>()
        .join(" ");
        // Pace explicit batches even on fast cache hits from the provider.
        tokio::time::sleep(Duration::from_millis(350)).await;
        let mut failed = false;
        for source in ["netease", "qq"] {
            let candidates = if source == "netease" {
                search_netease_lyrics(&terms).await
            } else {
                search_qq_lyrics(&terms).await
            };
            match candidates {
                Ok(items) => match unique_match(t, items) {
                    Ok(None) => continue,
                    matched => return Ok(matched.ok().flatten()),
                },
                Err(_) => failed = true,
            }
        }
        if missing_artist(&t.artist) {
            return if failed {
                Err("匹配服务暂不可用".into())
            } else {
                Ok(None)
            };
        }
    }
    let items = lookup_musicbrainz(&netease_client()?, &t.title, &t.artist).await?;
    Ok(unique_match(t, items).ok().flatten())
}

fn apply_match(t: &mut Track, c: &OnlineLyricCandidate) {
    if missing_artist(&t.artist) {
        t.artist = c.artist.trim().to_owned()
    }
    if t.album.as_deref().is_none_or(missing_album) {
        t.album = Some(c.album.trim().to_owned())
    }
    if c.source == "musicbrainz" && t.provider.as_deref().is_none_or(|s| s == "musicbrainz") {
        t.provider.get_or_insert(c.source.clone());
        t.recording.get_or_insert(c.id.clone());
        t.release.get_or_insert(c.cover_id.clone());
    }
}

async fn artwork(app: &AppHandle, source: &str, id: &str, manual: bool) -> Result<String, String> {
    let url = cover_url(source, id).await?;
    let bytes = fetch_cover(&url).await?;
    let app = app.clone();
    run_blocking(move || cache_image(&cover_cache_directory(&app)?, &bytes, manual)).await
}

pub(super) async fn complete(
    app: &AppHandle,
    path: &str,
    mode: Mode,
) -> Result<Completion, String> {
    let handle = app.clone();
    let path = path.to_owned();
    let initial = run_blocking(move || {
        let db = database(&handle)?;
        let Some(old) = load(&db, &path)? else {
            return Ok(None);
        };
        if !same_file(&path, &old) {
            return Ok(None);
        }
        let cache = cover_cache_directory(&handle)?;
        let (t, need, repaired) = local(&db, &path, &old, &cache);
        Ok(Some((path, old, t, need, cache, repaired, db)))
    })
    .await?;
    let Some((path, old, mut t, mut need, cache, repaired, mut db)) = initial else {
        return Ok(Completion {
            skipped: true,
            ..Default::default()
        });
    };
    let mut outcome = Completion {
        cover: repaired,
        ..Default::default()
    };
    let last = if mode == Mode::Passive {
        old.attempt
    } else {
        old.batch
    };
    let recent = last.is_some_and(|v| (0..7 * 86_400_000).contains(&now_ms().saturating_sub(v)));
    let searchable = !missing_title(&t.title)
        && (!missing_artist(&t.artist)
            || (mode == Mode::Online && t.title.contains('-') && t.duration.unwrap_or(0) > 0));
    if mode != Mode::Local
        && searchable
        && (need || (mode == Mode::Online && t.album.as_deref().is_none_or(missing_album)))
        && (!recent || (need && old.cover.is_some() && mode == Mode::Online))
    {
        match find_match(&t, mode).await {
            Ok(Some(candidate)) => {
                apply_match(&mut t, &candidate);
                if need {
                    match artwork(app, &candidate.source, &candidate.cover_id, false).await {
                        Ok(p) => {
                            t.cover = Some(p);
                            need = false
                        }
                        Err(_) => outcome.network_error = true,
                    }
                }
            }
            Err(_) => outcome.network_error = true,
            Ok(None) => {}
        }
        if mode == Mode::Passive {
            t.attempt = Some(now_ms())
        } else if !outcome.network_error {
            t.batch = Some(now_ms())
        }
    }
    outcome.unresolved = need
        || t.cover.as_deref().is_some_and(|p| !Path::new(p).is_file())
        || missing_title(&t.title)
        || missing_artist(&t.artist)
        || t.album.as_deref().is_none_or(missing_album)
        || t.duration.unwrap_or(0) <= 0;
    if old == t {
        return Ok(outcome);
    }
    run_blocking(move || store(&mut db, &path, &old, &t, outcome, &cache)).await
}

pub(super) async fn pick_online_cover(
    app: AppHandle,
    path: String,
    source: String,
    id: String,
) -> Result<Option<LibraryTrack>, String> {
    let handle = app.clone();
    let name = path.clone();
    let old =
        run_blocking(move || load(&database(&handle)?, &name)?.ok_or("歌曲不在曲库中".into()))
            .await?;
    let cover = artwork(&app, &source, &id, true).await?;
    run_blocking(move || {
        let db = database(&app)?;
        let n = db
            .execute(
                "UPDATE library_tracks SET cover_path=?2 WHERE path=?1 AND cover_path IS ?3
            AND file_size IS ?4 AND file_modified_ms IS ?5 AND added_at_ms IS ?6",
                params![path, cover, old.cover, old.size, old.modified, old.added],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("歌曲或封面已更改，请重新选择".into());
        }
        Ok(query_tracks(&db)?.into_iter().find(|t| t.path == path))
    })
    .await
}

#[cfg(test)]
mod tests;
