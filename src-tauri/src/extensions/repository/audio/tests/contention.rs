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

    let (store, old, next, domains) = audio_store(&fixture);
    let mut count = 0;
    for total in [100, 4096] {
        let state = store
            .with(|repo| {
                fill_queue(repo, &fixture, &old, &mut count, total)?;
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

fn audio_store(fixture: &Fixture) -> (RepoHandle, String, String, Vec<String>) {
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
    (store, old, next, domains)
}

fn fill_queue(
    repo: &mut Repository,
    fixture: &Fixture,
    old: &str,
    count: &mut usize,
    total: usize,
) -> Result<()> {
    while *count < total {
        let size = (total - *count).min(100);
        let mut plan = fixture.plan(size);
        plan.package_digest = old.to_owned();
        for item in &mut plan.items {
            item.source_data["locator"] = json!("a".repeat(1024));
        }
        let proof = propose(&repo.db, &plan)?;
        confirm(&mut repo.db, &format!("batch{count}"), &proof, |_| true)?;
        *count += size;
    }
    Ok(())
}

// Exercise the same file sync and SQLite checkpoint as the download driver.
// Supply bytes locally so network jitter cannot hide repository lock contention.
fn during_transfer<T>(
    store: &RepoHandle,
    current: &Task,
    writer: &mut super::super::file::Writer,
    samples: &mut Samples,
    operation: impl FnOnce() -> T,
) -> (T, usize, Duration) {
    let (stop, done) = std::sync::mpsc::channel::<()>();
    thread::scope(|scope| {
        let transfer = scope.spawn(move || {
            let chunk = vec![17; 1024 * 1024];
            let mut count = 0;
            let mut peak = Duration::ZERO;
            while matches!(
                done.recv_timeout(Duration::from_millis(8)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            ) {
                writer.write(&chunk).unwrap();
                let partial = writer.checkpoint().unwrap();
                let wait = Instant::now();
                let stopping = store
                    .with(|repo| {
                        peak = peak.max(wait.elapsed());
                        repo.checkpoint_download(
                            &current.spec.id,
                            current.attempt,
                            writer.bytes,
                            &partial,
                        )?;
                        Ok(task(&repo.db, &current.spec.id)?.state == State::Stopping)
                    })
                    .unwrap();
                count += 1;
                if stopping {
                    break;
                }
            }
            (count, peak)
        });
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            samples.run(store, operation)
        }));
        drop(stop);
        let (count, peak) = transfer.join().unwrap();
        (
            result.unwrap_or_else(|e| std::panic::resume_unwind(e)),
            count,
            peak,
        )
    })
}

#[test]
#[ignore = "continuous transfer benchmark, run with --release --features plugin-release-candidate"]
fn transfer_contention_profile() {
    let fixture = Fixture::new();
    let (store, old, next, domains) = audio_store(&fixture);
    let (state, id) = store
        .with(|repo| {
            fill_queue(repo, &fixture, &old, &mut 0, 4096)?;
            Ok((repo.state.clone(), queued_heads(&repo.db)?.remove(0)))
        })
        .unwrap();
    let mut preview = Samples::default();
    let mut apply = Samples::default();
    let mut waits = [vec![], vec![]];
    let mut writes = [0; 2];
    let total = 128 * 1024 * 1024;
    for sample in 0..SAMPLES {
        let (revision, current) = store
            .with(|repo| {
                let task = claim(&repo.db, &id)?;
                begin_transfer(&repo.db, &task, &validator("\"strong\"", total))?;
                Ok((repo.state.revision, task))
            })
            .unwrap();
        let mut writer = super::super::file::Writer::open(&current, total).unwrap();
        let (review, n, wait) =
            during_transfer(&store, &current, &mut writer, &mut preview, || {
                store.preview_update(revision, PACKAGE, &next).unwrap()
            });
        assert_eq!((review.tasks.resumable, review.tasks.active), (4096, 4096));
        let (_, m, wait_apply) = during_transfer(&store, &current, &mut writer, &mut apply, || {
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
        if sample > 0 {
            assert!(n > 0 && m > 0);
            waits[0].push(wait);
            waits[1].push(wait_apply);
            writes[0] += n;
            writes[1] += m;
        }
        store.with(|repo| {
            let stopped = task(&repo.db,&id)?;
            assert!(stopped.state == State::Stopping);
            assert_eq!(stopped.downloaded, writer.bytes);
            assert_eq!(stopped.partial.unwrap().hash, writer.checkpoint()?.hash);
            finish_stop(&repo.db,&id,current.attempt)?;
            repo.save(state.clone())?;
            assert_eq!(repo.db.execute("UPDATE audio_tasks SET state='queued', reason=NULL, downloaded=0, partial=NULL, total=NULL, validator=NULL WHERE state='paused'",[]).unwrap(),4096);
            Ok(())
        }).unwrap();
        drop(writer);
        fs::remove_file(current.spec.paths().unwrap().0).unwrap();
    }
    preview.report("transfer-preview");
    apply.report("transfer-begin");
    for (i, wait) in waits.iter_mut().enumerate() {
        wait.sort_unstable();
        println!(
            "PROFILE writer-{} writes={} peak_wait_p50={} peak_wait_p95={}",
            ["preview", "begin"][i],
            writes[i],
            wait[10].as_micros(),
            wait[19].as_micros()
        );
    }
}

// A real loopback response straddles another package's maintenance boundary.
// Gate the response instead of making the correctness test depend on disk speed.
#[tokio::test]
async fn unrelated_http_download_keeps_its_attempt_and_prefix_across_upgrade() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const BLOCK: usize = 1024 * 1024;
    let fixture = Fixture::new();
    let (store, old, next, domains) = audio_store(&fixture);
    let (revision, current) = store
        .with(|repo| {
            fill_queue(repo, &fixture, &old, &mut 0, 128)?;
            let mut plan = fixture.plan(1);
            plan.package_id = "com.example.other".into();
            let proof = propose(&repo.db, &plan)?;
            let ids = confirm(&mut repo.db, "other", &proof, |_| true)?;
            let current = claim(&repo.db, &ids[0])?;
            begin_transfer(
                &repo.db,
                &current,
                &validator("\"strong\"", (3 * BLOCK) as u64),
            )?;
            Ok((repo.state.revision, current))
        })
        .unwrap();
    let server = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let address = server.local_addr().unwrap();
    let (send, mut resume) = tokio::sync::mpsc::channel(1);
    let serving = tokio::spawn(async move {
        let (mut socket, _) = server.accept().await.unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            request.push(socket.read_u8().await.unwrap());
        }
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nETag: \"strong\"\r\nConnection: close\r\n\r\n", 3 * BLOCK);
        socket.write_all(head.as_bytes()).await.unwrap();
        for byte in 1..=3 {
            resume.recv().await.unwrap();
            socket.write_all(&vec![byte; BLOCK]).await.unwrap();
        }
    });
    let mut response = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(15))
        .build()
        .unwrap()
        .get(format!("http://{address}/audio"))
        .send()
        .await
        .unwrap();
    let mut writer =
        super::super::file::Writer::open(&current, response.content_length().unwrap()).unwrap();
    let mut review_id = String::new();
    for block in 1..=3 {
        send.send(()).await.unwrap();
        while writer.bytes < (block * BLOCK) as u64 {
            writer
                .write(&response.chunk().await.unwrap().unwrap())
                .unwrap();
        }
        let partial = writer.checkpoint().unwrap();
        store
            .with(|repo| {
                repo.checkpoint_download(&current.spec.id, current.attempt, writer.bytes, &partial)
            })
            .unwrap();
        if block == 1 {
            let review = store.preview_update(revision, PACKAGE, &next).unwrap();
            assert_eq!(review.tasks.active, 128);
            review_id = review.review_id;
        } else if block == 2 {
            store
                .start_update(
                    revision,
                    PACKAGE,
                    &next,
                    &review_id,
                    domains.clone(),
                    vec![],
                    Default::default(),
                )
                .unwrap();
        }
    }
    serving.await.unwrap();
    let saved = store.with(|repo| task(&repo.db, &current.spec.id)).unwrap();
    assert_eq!(saved.state, State::Transferring);
    assert_eq!(saved.attempt, current.attempt);
    assert_eq!(saved.downloaded, (3 * BLOCK) as u64);
    drop(writer);
    let bytes = fs::read(current.spec.paths().unwrap().0).unwrap();
    assert_eq!(
        saved.partial.unwrap().hash,
        blake3::hash(&bytes).to_hex().as_str()
    );
    for (index, chunk) in bytes.chunks(BLOCK).enumerate() {
        assert!(chunk.iter().all(|&byte| byte == (index + 1) as u8));
    }
}

// Compare actual WAL frames, including repeated writes of a page within a
// transaction. The file length alone includes space recycled from earlier work.
#[test]
#[ignore = "bulk pause benchmark, run with --release --features plugin-release-candidate"]
fn pause_contention_profile() {
    let fixture = Fixture::new();
    let (store, old, _, _) = audio_store(&fixture);
    let mut count = 0;
    for total in [100, 4096] {
        let (state, page_size) = store
            .with(|repo| {
                fill_queue(repo, &fixture, &old, &mut count, total)?;
                let size: i64 = repo
                    .db
                    .query_row("PRAGMA page_size", [], |r| r.get(0))
                    .unwrap();
                Ok((repo.state.clone(), size))
            })
            .unwrap();
        let mut samples = Samples::default();
        let mut frames = Vec::new();
        for round in 0..SAMPLES {
            store
                .with(|repo| {
                    let busy: i64 = repo
                        .db
                        .query_row("PRAGMA wal_checkpoint(RESTART)", [], |r| r.get(0))
                        .unwrap();
                    assert_eq!(busy, 0);
                    Ok(())
                })
                .unwrap();
            samples.run(&store, || {
                store
                    .with_checkpoint(
                        |repo| repo.large_queue(Some(PACKAGE)),
                        |repo| repo.toggle(repo.state.revision, PACKAGE, false),
                    )
                    .unwrap()
            });
            store.with(|repo| {
                let pages: i64 = repo.db.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |r| r.get(1)).unwrap();
                assert!(pages > 0);
                if round > 0 { frames.push(pages); }
                repo.save(state.clone())?;
                let paused = repo.db.execute(
                    "UPDATE audio_tasks SET state='queued',reason=NULL WHERE state='paused' AND reason='SOURCE_REVOKED'",[]
                ).unwrap();
                assert_eq!(paused, total);
                Ok(())
            }).unwrap();
        }
        frames.sort_unstable();
        samples.report(&format!("pause-{total}"));
        println!(
            "PROFILE pause-{total} frames_p50={} frames_p95={} bytes_p50={}",
            frames[10],
            frames[19],
            frames[10] * (page_size + 24)
        );
    }
    // Compare scheduler work with the same split rows and both index layouts.
    store
        .with(|repo| {
            for index in ["package", "package-state"] {
                if index == "package-state" {
                    repo.db
                        .execute_batch(
                            "DROP INDEX audio_tasks_package;
                    CREATE INDEX audio_tasks_package_state ON audio_tasks(package_id, state);",
                        )
                        .unwrap();
                }
                let mut times = Vec::new();
                for _ in 0..SAMPLES {
                    let tx = repo.db.transaction().unwrap();
                    let start = Instant::now();
                    let heads = queued_heads(&tx)?;
                    assert_eq!(heads.len(), 1);
                    claim(&tx, &heads[0])?;
                    times.push(start.elapsed().as_micros());
                    tx.rollback().unwrap();
                }
                times.remove(0);
                times.sort_unstable();
                println!(
                    "PROFILE scheduler-{index} us p50={} p95={}",
                    times[10], times[19]
                );
            }
            Ok(())
        })
        .unwrap();
}
