-- A different recording can replace the file at the same path. Keep the
-- history replacement trigger working, and keep explicit artwork choices.
title=CASE WHEN (file_size IS NOT excluded.file_size OR file_modified_ms IS NOT excluded.file_modified_ms)
           OR lower(trim(title)) IN ('','未知歌曲','unknown title') THEN excluded.title ELSE title END,
artist=CASE WHEN (file_size IS NOT excluded.file_size OR file_modified_ms IS NOT excluded.file_modified_ms)
            AND (title<>excluded.title OR excluded.artist NOT IN ('','未知艺术家'))
            OR lower(trim(artist)) IN ('','未知艺术家','未知歌手','unknown artist')
            THEN excluded.artist ELSE artist END,
album=CASE WHEN (file_size IS NOT excluded.file_size OR file_modified_ms IS NOT excluded.file_modified_ms)
            AND (title<>excluded.title OR artist<>excluded.artist AND excluded.artist NOT IN ('','未知艺术家'))
            OR album IS NULL OR lower(trim(album)) IN ('','未知专辑','unknown album')
            THEN excluded.album ELSE album END,
cover_path=CASE WHEN cover_path IS NULL OR trim(cover_path)='' THEN excluded.cover_path
               WHEN replace(cover_path,'\','/') GLOB '*/manual-*' OR replace(cover_path,'\','/') GLOB '*/online-*' THEN cover_path
               WHEN file_size IS NOT excluded.file_size OR file_modified_ms IS NOT excluded.file_modified_ms THEN
                   CASE WHEN title<>excluded.title OR artist<>excluded.artist AND excluded.artist NOT IN ('','未知艺术家')
                        THEN excluded.cover_path ELSE COALESCE(cover_path,excluded.cover_path) END
               ELSE cover_path END,
duration_ms=CASE WHEN file_size IS NOT excluded.file_size OR file_modified_ms IS NOT excluded.file_modified_ms
                     OR COALESCE(duration_ms,0)<=0 THEN excluded.duration_ms ELSE duration_ms END,
