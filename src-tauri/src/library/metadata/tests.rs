use super::*;

struct Fixture {
    db: Connection,
    root: PathBuf,
    path: String,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "nano-metadata-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let path = normalized_path_string(&root.join("song.m4a"));
        fs::write(&path, []).unwrap();
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE library_tracks(path TEXT PRIMARY KEY,title TEXT,artist TEXT,album TEXT,
            cover_path TEXT,duration_ms INTEGER,external_provider TEXT,external_recording_id TEXT,external_release_id TEXT,
            file_size INTEGER,file_modified_ms INTEGER,added_at_ms INTEGER,metadata_lookup_attempted_ms INTEGER,
            lyric_cache TEXT,media_kind TEXT DEFAULT 'audio', favorite INTEGER DEFAULT 1);
            CREATE TABLE history_tracks(live_path TEXT,title TEXT,artist TEXT,album TEXT,cover_path TEXT);
            CREATE TABLE annual_archives(summary TEXT);
            INSERT INTO annual_archives VALUES ('frozen');").unwrap();
        db.execute("INSERT INTO library_tracks(path,title,artist,duration_ms,file_size) VALUES(?1,'Snow','A',220000,0)",[&path]).unwrap();
        db.execute(
            "INSERT INTO history_tracks VALUES(?1,'Snow','A',NULL,NULL)",
            [&path],
        )
        .unwrap();
        migrate(&mut db).unwrap();
        migrate(&mut db).unwrap();
        Self { root, path, db }
    }
    fn track(&self) -> Track {
        load(&self.db, &self.path).unwrap().unwrap()
    }
}
fn candidate() -> OnlineLyricCandidate {
    OnlineLyricCandidate {
        id: "1".into(),
        cover_id: "2".into(),
        source: "netease".into(),
        title: "Snow".into(),
        artist: "A".into(),
        album: "W".into(),
        duration_ms: Some(220001),
        cover_url: None,
    }
}
fn png(color: u8) -> Vec<u8> {
    let mut buf = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_pixel(4, 4, image::Rgb([color, 0, 0]))
        .write_to(&mut buf, image::ImageFormat::Png)
        .unwrap();
    buf.into_inner()
}

#[test]
fn blank_provider_images_are_not_automatically_cached_or_substituted_for_manual_art() {
    let f = Fixture::new();
    for color in [[255, 255, 255, 255], [1, 2, 3, 0]] {
        let mut buf = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(4, 4, image::Rgba(color))
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        let bytes = buf.into_inner();
        let manual = cache_image(&f.root, &bytes, true).unwrap();
        assert!(cache_image(&f.root, &bytes, false).is_err());
        assert_eq!(fs::read(manual).unwrap(), bytes);
    }
}

#[test]
fn rejects_ambiguous_release_substring_artist_and_wrong_version() {
    let f = Fixture::new();
    let mut t = f.track();
    assert!(matches_track(&t, &candidate()));
    for c in [
        OnlineLyricCandidate {
            artist: "AA".into(),
            ..candidate()
        },
        OnlineLyricCandidate {
            title: "Snow (Live)".into(),
            ..candidate()
        },
        OnlineLyricCandidate {
            duration_ms: Some(181000),
            ..candidate()
        },
    ] {
        assert!(!matches_track(&t, &c));
    }
    assert!(unique_match(
        &t,
        vec![
            candidate(),
            OnlineLyricCandidate {
                cover_id: "3".into(),
                ..candidate()
            }
        ]
    )
    .is_err());
    t.album = Some("Other".into());
    assert!(!matches_track(&t, &candidate()));
    t.album = None;
    t.artist = "未知艺术家".into();
    assert!(!matches_track(&t, &candidate()));
    t.title = "Snow-A".into();
    assert!(matches_track(&t, &candidate()));
    t.duration = None;
    assert!(!matches_track(&t, &candidate()));
}
#[test]
fn album_can_be_filled_with_protected_art_and_frozen_archive() {
    let mut f = Fixture::new();
    f.db.execute(
        "UPDATE library_tracks SET cover_path='manual-chosen.jpg'",
        [],
    )
    .unwrap();
    let old = f.track();
    let mut t = old.clone();
    apply_match(&mut t, &candidate());
    let result = store(&mut f.db, &f.path, &old, &t, Completion::default(), &f.root).unwrap();
    assert!(result.metadata && !result.cover);
    assert_eq!(f.track().cover, old.cover);
    assert_eq!(
        f.db.query_row("SELECT album FROM history_tracks", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "W"
    );
    assert_eq!(
        f.db.query_row("SELECT summary FROM annual_archives", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "frozen"
    );
    let old = f.track();
    t.album = Some("wrong".into());
    assert!(
        store(&mut f.db, &f.path, &old, &t, Completion::default(), &f.root)
            .unwrap()
            .skipped
    );
    assert_eq!(f.track(), old);
}
#[test]
fn a_late_match_cannot_replace_manual_art_or_new_files() {
    let mut f = Fixture::new();
    let old = f.track();
    let t = Track {
        cover: Some("matched-a.jpg".into()),
        ..old.clone()
    };
    f.db.execute("UPDATE library_tracks SET cover_path='manual-new.png'", [])
        .unwrap();
    assert!(
        store(&mut f.db, &f.path, &old, &t, Completion::default(), &f.root)
            .unwrap()
            .skipped
    );
    assert_eq!(f.track().cover.as_deref(), Some("manual-new.png"));
    f.db.execute("UPDATE library_tracks SET cover_path=NULL", [])
        .unwrap();
    fs::write(&f.path, [1, 2]).unwrap();
    assert!(
        store(&mut f.db, &f.path, &old, &t, Completion::default(), &f.root)
            .unwrap()
            .skipped
    );
}
#[test]
fn cache_is_validated_deduplicated_and_manual_entries_are_never_repaired() {
    let f = Fixture::new();
    let mut t = f.track();
    assert!(cache_image(&f.root, b"not image", false).is_err());
    let data = png(1);
    let p = cache_image(&f.root, &data, false).unwrap();
    let manual = cache_image(&f.root, &data, true).unwrap();
    assert_ne!(p, manual);
    t.cover = Some(p.clone());
    assert!(!needs_cover(&t, &f.root));
    fs::write(&p, b"corrupt").unwrap();
    assert!(needs_cover(&t, &f.root));
    assert_eq!(cache_image(&f.root, &data, false).unwrap(), p);
    assert!(!needs_cover(&t, &f.root));
    for name in [
        "manual-custom.jpg",
        "manual-online-test.jpg",
        "online-123.jpg",
        "external.png",
    ] {
        t.cover = Some(normalized_path_string(&f.root.join(name)));
        assert!(!needs_cover(&t, &f.root));
    }
}
#[test]
fn local_reuse_requires_one_distinct_automatic_album_image_and_consistent_credits() {
    let f = Fixture::new();
    let mut t = f.track();
    lyric_headers(&mut t, "[ti:Snow]\n[ar:AA]\n[al:W]");
    assert_eq!(t.album, None);
    lyric_headers(&mut t, "[ti:Snow]\n[ar:A]\n[al:W]");
    let p = cache_image(&f.root, &png(1), false).unwrap();
    let manual = cache_image(&f.root, &png(2), true).unwrap();
    let insert = |name: &str, img: &str| {
        f.db.execute(
            "INSERT INTO library_tracks(path,artist,album,cover_path) VALUES(?1,'A','W',?2)",
            [name, img],
        )
        .unwrap();
    };
    insert("m", &manual);
    assert_eq!(album_art(&f.db, &t, &f.root), None);
    insert("a", &p);
    assert_eq!(album_art(&f.db, &t, &f.root), Some(p));
    insert("b", &cache_image(&f.root, &png(3), false).unwrap());
    assert_eq!(album_art(&f.db, &t, &f.root), None);
}
#[test]
fn rescan_preserves_existing_information_but_resets_bindings_for_replacement() {
    let f = Fixture::new();
    f.db.execute("UPDATE library_tracks SET cover_path='/covers/manual-chosen.png',album='W',metadata_details='{\"genre\":\"Pop\"}'",[]).unwrap();
    let old = f.track();
    let sql = concat!(
        "INSERT INTO library_tracks(path,title,artist,album,cover_path,file_size,duration_ms)
        VALUES(?1,'Other','Other','Other','cover.jpg',?2,1) ON CONFLICT(path) DO UPDATE SET ",
        include_str!("../metadata_rescan.sql"),
        "file_size=excluded.file_size"
    );
    f.db.execute(sql, params![f.path, 0]).unwrap();
    assert_eq!(old, f.track());
    f.db.execute(sql, params![f.path, 100]).unwrap();
    assert_eq!(f.track().title, "Other");
    assert_eq!(f.track().cover, old.cover);
    assert!(f.track().details.is_empty());
}
#[test]
fn fragmented_m4a_reads_movie_duration_and_rejects_truncated_headers() {
    let f = Fixture::new();
    let mut bytes = b"\0\0\0$moov\0\0\0\x1cmvhd".to_vec();
    bytes.extend([0; 12]);
    bytes.extend(1000u32.to_be_bytes());
    bytes.extend(235123u32.to_be_bytes());
    fs::write(&f.path, &bytes).unwrap();
    assert_eq!(m4a_duration::read(Path::new(&f.path)), Some(235123));
    fs::write(&f.path, &bytes[..35]).unwrap();
    assert_eq!(m4a_duration::read(Path::new(&f.path)), None);
}

#[tokio::test]
#[ignore = "explicit live metadata service check, no library data"]
async fn public_metadata_and_artwork_smoke() {
    let t = Track {
        artist: "周杰伦".into(),
        title: "晴天".into(),
        album: Some("叶惠美".into()),
        ..Default::default()
    };
    let c = find_match(&t, Mode::Online)
        .await
        .unwrap()
        .expect("one matching album");
    eprintln!("verified {} metadata", c.source);
    let url = cover_url(&c.source, &c.cover_id).await.unwrap();
    let data = fetch_cover(&url).await.unwrap();
    let f = Fixture::new();
    let cached = cache_image(&f.root, &data, false).unwrap();
    assert_eq!(fs::read(cached).unwrap(), data);
}
