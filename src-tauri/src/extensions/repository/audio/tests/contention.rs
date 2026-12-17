//! Opt-in native benchmark. Only temporary repositories, no network or real downloads.
use super::*;
use crate::extensions::commands::RepoHandle;
use image::ImageEncoder;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Barrier,
    },
    thread,
    time::Duration,
};

const PACKAGE: &str = "com.example.audio";
const SAMPLES: usize = 22; // Warm up once, then retain 21 samples.

// A second thread submits an independent cancellation every millisecond.
// Time only mutex acquisition, excluding the cancellation handler and worker cleanup.
fn measure<T>(store: &RepoHandle, operation: impl FnOnce() -> T) -> (T, Duration, Duration) {
    let started = Barrier::new(2);
    let done = AtomicBool::new(false);
    thread::scope(|scope| {
        let probe = scope.spawn(|| {
            started.wait();
            let mut peak = Duration::ZERO;
            while !done.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(1));
                if done.load(Ordering::Acquire) {
                    break;
                }
                let wait = Instant::now();
                store
                    .with(|repo| {
                        peak = peak.max(wait.elapsed());
                        repo.cancel_lyric_query("aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa".into());
                        Ok(())
                    })
                    .unwrap();
            }
            peak
        });
        started.wait();
        let start = Instant::now();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(operation));
        let elapsed = start.elapsed();
        done.store(true, Ordering::Release);
        let wait = probe.join().unwrap();
        (
            result.unwrap_or_else(|error| std::panic::resume_unwind(error)),
            elapsed,
            wait,
        )
    })
}

#[derive(Default)]
struct Samples(Vec<(Duration, Duration)>);

impl Samples {
    fn run<T>(&mut self, store: &RepoHandle, operation: impl FnOnce() -> T) -> T {
        let (result, elapsed, wait) = measure(store, operation);
        self.0.push((elapsed, wait));
        result
    }
    fn report(&self, label: &str) {
        let mut elapsed: Vec<_> = self.0[1..].iter().map(|v| v.0.as_micros()).collect();
        let mut waits: Vec<_> = self.0[1..].iter().map(|v| v.1.as_micros()).collect();
        elapsed.sort_unstable();
        waits.sort_unstable();
        println!("PROFILE {label} us n={} elapsed_p50={} elapsed_p95={} peak_wait_p50={} peak_wait_p95={} max={}",
            elapsed.len(), elapsed[10], elapsed[19], waits[10], waits[19], waits[20]);
    }
}

fn large_archive(fixture: &Fixture) -> PathBuf {
    let path = fixture.0.join("large.nmplugin");
    let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    let mut add = |key: &str, data: &[u8]| {
        zip.start_file(key, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(data).unwrap();
    };
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../../examples/plugins/harbor/manifest.json"
    ))
    .unwrap();
    let template = manifest["contributions"][0].clone();
    manifest["contributions"] = json!([]);
    add(
        "icon.png",
        include_bytes!("../../../../../../examples/plugins/harbor/icon.png"),
    );
    add(
        "LICENSE.txt",
        include_bytes!("../../../../../../examples/plugins/harbor/LICENSE.txt"),
    );
    let mut pixels = vec![0u8; 768 * 768 * 3];
    let mut seed = 17u32;
    for pixel in &mut pixels {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        *pixel = (seed >> 24) as u8;
    }
    for index in 0..12 {
        let file = format!("art-{index}.png");
        pixels[0] = index;
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&pixels, 768, 768, image::ExtendedColorType::Rgb8)
            .unwrap();
        add(&file, &png);
        let mut item = template.clone();
        item["id"] = json!(format!("art-{index}"));
        item["background"] = json!(file);
        manifest["contributions"].as_array_mut().unwrap().push(item);
    }
    add("manifest.json", &serde_json::to_vec(&manifest).unwrap());
    zip.finish().unwrap();
    println!("PROFILE bytes={}", fs::metadata(&path).unwrap().len());
    path
}

#[test]
#[ignore = "performance measurement, run with --release --features plugin-release-candidate"]
fn lock_contention_profile() {
    let fixture = Fixture::new();
    let path = large_archive(&fixture);
    let store = RepoHandle::new(Repository::open(&fixture.0.join("import.sqlite")).unwrap());
    let mut inspect = Samples::default();
    let mut install = Samples::default();
    for _ in 0..SAMPLES {
        let preview = inspect.run(&store, || {
            store.inspect(|| Repository::read_import(&path)).unwrap()
        });
        let ticket = preview["ticket"].as_str().unwrap();
        install.run(&store, || {
            store
                .with_checkpoint(
                    |repo| repo.large_install(ticket),
                    |repo| repo.install(repo.state.revision, ticket),
                )
                .unwrap()
        });
        store
            .with(|repo| repo.remove(repo.state.revision, "com.example.harbor"))
            .unwrap();
    }
    inspect.report("inspect");
    install.report("install");

    let mut repo = Repository::open(&fixture.0.join("queue.sqlite")).unwrap();
    let mut manifest: Value = serde_json::from_str(include_str!(
        "../../../../../../examples/plugins/audio-demo/manifest.json"
    ))
    .unwrap();
    manifest["id"] = json!(PACKAGE);
    manifest["contributions"][0]["id"] = json!("audio");
    manifest["contributions"][0]["formats"] = json!(["m4a"]);
    let install = |repo: &mut Repository, manifest: &Value| {
        fixture.install_package(
            repo,
            &[
                ("manifest.json", &serde_json::to_vec(manifest).unwrap()),
                (
                    "icon.png",
                    include_bytes!("../../../../../../examples/plugins/audio-demo/icon.png"),
                ),
                (
                    "LICENSE.txt",
                    include_bytes!("../../../../../../examples/plugins/audio-demo/LICENSE.txt"),
                ),
                (
                    "source.js",
                    include_bytes!("../../../../../../examples/plugins/audio-demo/source.js"),
                ),
            ],
        )
    };
    let old = install(&mut repo, &manifest);
    manifest["version"] = json!("2.0.0");
    let next = install(&mut repo, &manifest);
    let domains = vec!["interactive-examples.mdn.mozilla.net".to_owned()];
    repo.state.packages[0].enabled = true;
    repo.state.packages[0].versions[0].grants = domains.clone();
    let store = RepoHandle::new(repo);
    let mut count = 0;
    for total in [100, 4096] {
        let state = store
            .with(|repo| {
                while count < total {
                    let size = (total - count).min(100);
                    let mut plan = fixture.plan(size);
                    plan.package_digest = old.clone();
                    for item in &mut plan.items {
                        item.source_data["locator"] = json!("a".repeat(1024));
                    }
                    let proof = propose(&repo.db, &plan)?;
                    confirm(&mut repo.db, &format!("batch{count}"), &proof, |_| true)?;
                    count += size;
                }
                Ok(repo.state.clone())
            })
            .unwrap();
        let mut preview = Samples::default();
        let mut apply = Samples::default();
        let mut poll = Samples::default();
        let reset = || {
            store
                .with(|repo| {
                    // Restoring source authority may itself revoke tasks. Restore
                    // the queue last so every iteration really starts full.
                    repo.save(state.clone())?;
                    let changed = repo.db.execute(
                        "UPDATE audio_tasks SET state='queued', reason=NULL WHERE state='paused'",
                        [],
                    ).unwrap();
                    assert_eq!(changed, total);
                    Ok(())
                })
                .unwrap()
        };
        for _ in 0..SAMPLES {
            let revision = store.with(|repo| Ok(repo.state.revision)).unwrap();
            poll.run(&store, || store.with(|repo| repo.audio_tasks(0)).unwrap());
            let review = preview.run(&store, || {
                store.preview_update(revision, PACKAGE, &next).unwrap()
            });
            assert_eq!(review.tasks.resumable, total);
            assert_eq!(review.tasks.active, total);
            apply.run(&store, || {
                store
                    .start_update(
                        revision,
                        PACKAGE,
                        &next,
                        &review.review_id,
                        domains.clone(),
                        vec![],
                        Default::default(),
                    )
                    .unwrap()
            });
            reset();
        }
        poll.report(&format!("list-{total}"));
        preview.report(&format!("preview-{total}"));
        apply.report(&format!("begin-{total}"));

        if total == 4096 {
            let safe = |repo: &mut Repository| {
                let before = repo.db.total_changes();
                let result = repo.safe(repo.state.revision, true)?;
                assert!(repo.db.total_changes() - before >= total as u64);
                Ok(result)
            };
            let mut inline = Samples::default();
            let mut deferred = Samples::default();
            for _ in 0..SAMPLES {
                inline.run(&store, || store.with(safe).unwrap());
                reset();
                deferred.run(&store, || {
                    store
                        .with_checkpoint(|repo| repo.large_queue(None), safe)
                        .unwrap()
                });
                reset();
            }
            inline.report("safe-inline-4096");
            deferred.report("safe-deferred-4096");
        }
    }
}
