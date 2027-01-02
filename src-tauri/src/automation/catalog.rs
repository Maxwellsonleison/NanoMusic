//! The host and stdio adapter use the same definitions for discovery and validation.
use serde_json::{json, Map, Value};
pub const SCOPES: &[&str] = &[
    "playback.read",
    "playback.control",
    "library.read",
    "favorites.write",
    "queue.read",
    "queue.write",
    "playlists.read",
    "playlists.write",
    "playlists.delete",
    "appearance.read",
    "appearance.write",
];
pub struct Tool {
    pub name: &'static str,
    pub scopes: &'static str,
    pub write: bool,
    pub args: &'static str,
    pub description: &'static str,
}
macro_rules! catalog {
 ($($name:literal,$scopes:literal,$write:literal,$args:literal,$desc:literal;)*)=>{
 pub const TOOLS:&[Tool]=&[$(Tool{name:$name,scopes:$scopes,write:$write,args:$args,description:$desc}),*];
 }
}
catalog! {
 "get_connection_status","",false,"","Check pairing. Open a pairing window in NanoMusic and call this again to connect.";
 "get_operation","",false,"operationId? operationKey?","Check an earlier write by exactly one of operationId or operationKey.";
 "get_playback_state","playback.read",false,"","Read playback and its revision. Times are milliseconds.";
 "pause","playback.control",true,"expectedRevision?","Pause loaded media.";
 "resume","playback.control",true,"expectedRevision?","Resume loaded media.";
 "next_track","playback.read playback.control",true,"expectedRevision","Advance within the current queue using playback revision.";
 "previous_track","playback.read playback.control",true,"expectedRevision","Restart after 3 seconds, otherwise select previous.";
 "seek","playback.read playback.control",true,"expectedRevision positionMs","Seek within current media using playback revision.";
 "set_volume","playback.control",true,"percent","Set player volume without unmuting.";
 "set_muted","playback.control",true,"muted","Set player mute.";
 "set_repeat_mode","playback.control",true,"mode","Set playback order.";
 "search_tracks","library.read",false,"query artist? album? limit? cursor?","Search local music by title, album or artist.";
 "get_favorites","library.read",false,"limit? cursor?","List favorite tracks, newest first.";
 "set_favorite","library.read favorites.write",true,"trackId favorite","Set the favorite flag of a library track.";
 "play_track","library.read playback.control queue.write",true,"trackId","Play a track, replacing the queue with library context.";
 "get_queue","queue.read library.read",false,"limit? cursor?","Read queue, item IDs and queue revision.";
 "enqueue_tracks","queue.read queue.write library.read",true,"expectedRevision trackIds placement","Insert new tracks at next or end, skipping duplicates.";
 "remove_queue_items","queue.read queue.write library.read",true,"expectedRevision itemIds","Remove queue items except the playing item.";
 "list_playlists","playlists.read",false,"limit? cursor?","List custom playlists and their individual revisions.";
 "get_playlist_tracks","playlists.read library.read",false,"playlistId limit? cursor?","List a playlist in playback order.";
 "create_playlist","playlists.read playlists.write",true,"title description? trackIds?","Create a playlist.";
 "update_playlist","playlists.read playlists.write",true,"playlistId expectedRevision title? description?","Provide at least one of title and description. Omitted fields are preserved.";
 "add_to_playlist","playlists.read playlists.write library.read",true,"playlistId expectedRevision trackIds","Append tracks to a playlist atomically.";
 "remove_from_playlist","playlists.read playlists.write library.read",true,"playlistId expectedRevision trackIds","Remove members without deleting files.";
 "move_playlist_track","playlists.read playlists.write library.read",true,"playlistId expectedRevision trackId beforeTrackId","Move a member before another or to the end (null).";
 "play_playlist","playlists.read library.read playback.control queue.write",true,"playlistId expectedRevision startTrackId?","Replace the queue and start this playlist.";
 "delete_playlist","playlists.read playlists.delete",true,"playlistId expectedRevision","Ask the user to delete a playlist in NanoMusic. Media files are retained.";
 "list_effects","appearance.read",false,"limit? cursor?","List permitted playback visuals and current preference.";
 "set_effect","appearance.read appearance.write",true,"effectId? mode?","Give exactly one of effectId or mode auto. Keeps reduced motion unchanged.";
 "list_themes","appearance.read",false,"limit? cursor?","List available interface themes.";
 "set_theme","appearance.read appearance.write",true,"themeId expectedRevision","Select a listed interface theme or the default.";

}
pub fn allowed(tool: &Tool, scopes: &[String]) -> bool {
    tool.name == "get_connection_status"
        || (!scopes.is_empty()
            && tool
                .scopes
                .split_whitespace()
                .all(|s| scopes.iter().any(|v| v == s)))
}
fn field(tool: &str, name: &str) -> Value {
    match name {
        "positionMs" => json!({"type":"integer","minimum":0,"maximum":9007199254740991u64}),
        "percent" => json!({"type":"integer","minimum":0,"maximum":100}),
        "limit" => json!({"type":"integer","minimum":1,"maximum":100}),
        "muted" | "favorite" => json!({"type":"boolean"}),
        "operationKey" => {
            json!({"type":"string","pattern":"^[a-zA-Z0-9_-]{16,64}$","description":"Unique per logical write. Reuse only to retry the exact same action within this session."})
        }
        "mode" if tool == "set_effect" => json!({"type":"string","enum":["auto"]}),
        "mode" => json!({"type":"string","enum":["order","all","single","shuffle"]}),
        "placement" => json!({"type":"string","enum":["next","end"]}),
        "title" | "description" | "query" | "album" | "artist" => {
            json!({"type":"string","minLength":if name=="description"{0}else{1},"maxLength":match name{"title"=>60,"description"=>240,_=>200}})
        }
        "trackIds" | "itemIds" => {
            json!({"type":"array","minItems":1,"maxItems":100,"items":field(tool,"trackId")})
        }
        "beforeTrackId" => json!({"anyOf":[field(tool,"trackId"),{"type":"null"}]}),
        _ => json!({"type":"string","pattern":"^[a-f0-9]{32}$"}),
    }
}
impl Tool {
    pub fn schema(&self, scopes: &[String]) -> Value {
        let mut props = Map::new();
        let mut required = Vec::new();
        for arg in self
            .args
            .split_whitespace()
            .chain(self.write.then_some("operationKey"))
        {
            let key = arg.trim_end_matches('?');
            if key == "trackIds" && !scopes.iter().any(|s| s == "library.read") {
                continue;
            }
            props.insert(key.into(), field(self.name, key));
            if arg == key {
                required.push(key);
            }
        }
        json!({"type":"object","properties":props,"required":required,"additionalProperties":false})
    }
    pub fn valid(&self, args: &Value, scopes: &[String]) -> bool {
        let spec = self.schema(scopes);
        let Some(params) = args.as_object() else {
            return false;
        };
        if !spec["required"]
            .as_array()
            .unwrap()
            .iter()
            .all(|key| params.contains_key(key.as_str().unwrap()))
        {
            return false;
        }
        if !params
            .iter()
            .all(|(key, v)| valid_field(&spec["properties"][key], v))
        {
            return false;
        }
        let one = |a: &str, b: &str| params.contains_key(a) != params.contains_key(b);
        match self.name {
            "get_operation" => one("operationId", "operationKey"),
            "set_effect" => one("mode", "effectId"),
            "update_playlist" => params.contains_key("title") || params.contains_key("description"),
            _ => true,
        }
    }
}
pub fn discovery(scopes: &[String]) -> Value {
    json!({"tools":TOOLS.iter().filter(|t|allowed(t,scopes)).map(|t|json!({
 "name":t.name,"description":t.description,"inputSchema":t.schema(scopes),
 "annotations":{"readOnlyHint":!t.write,"openWorldHint":false}
 })).collect::<Vec<_>>()})
}
fn valid_field(s: &Value, v: &Value) -> bool {
    if let Some(options) = s["anyOf"].as_array() {
        return options.iter().any(|o| valid_field(o, v));
    }
    if let Some(options) = s["enum"].as_array() {
        return options.contains(v);
    }
    match s["type"].as_str() {
        Some("integer") => v.as_u64().is_some_and(|n| {
            n >= s["minimum"].as_u64().unwrap() && n <= s["maximum"].as_u64().unwrap()
        }),
        Some("boolean") => v.is_boolean(),
        Some("null") => v.is_null(),
        Some("array") => v.as_array().is_some_and(|a| {
            (1..=100).contains(&a.len()) && a.iter().all(|item| valid_field(&s["items"], item))
        }),
        Some("string") => v.as_str().is_some_and(|text| {
            if let Some(pattern) = s["pattern"].as_str() {
                return regex::Regex::new(pattern).unwrap().is_match(text);
            }
            (s["minLength"] == 0 || !text.trim().is_empty())
                && text.chars().count() <= s["maxLength"].as_u64().unwrap() as usize
                && !text.chars().any(|c| {
                    c.is_control() && (s["maxLength"] != 240 || !matches!(c, '\n' | '\r' | '\t'))
                })
        }),
        _ => false,
    }
}
