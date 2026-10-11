#import <AppKit/AppKit.h>
#import <MediaPlayer/MediaPlayer.h>

typedef void (*NanoMediaCallback)(const char *, double);
static NanoMediaCallback nanoCallback;
static NSMutableArray *nanoTargets;
static NSString *nanoArtworkKey;
static MPMediaItemArtwork *nanoArtwork;

// Native panels use AppKit's field editor rather than the WKWebView. Preserve
// its standard Select All action before forwarding commands to a webview.
bool nanomusic_select_native_text(void) {
    NSWindow *window = NSApp.keyWindow;
    id responder = window.firstResponder;
    // Modern open/save panels host an out-of-process remote view. Forward via
    // the responder chain, just like AppKit's standard Select All menu item.
    if ([responder isKindOfClass:NSTextView.class] ||
        [responder isKindOfClass:NSTextField.class] ||
        [window isKindOfClass:NSPanel.class] || window.attachedSheet || NSApp.modalWindow) {
        [NSApp sendAction:@selector(selectAll:) to:nil from:nil];
        return true;
    }
    return false;
}

// All entry points run on the AppKit main thread. Targets and artwork remain
// owned for the lifetime of the application, including when its window hides.
static void NanoTarget(MPRemoteCommand *command, const char *action) {
    id target = [command addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        if (!nanoCallback) return MPRemoteCommandHandlerStatusCommandFailed;
        double value = 0;
        if ([event isKindOfClass:MPChangePlaybackPositionCommandEvent.class]) {
            value = ((MPChangePlaybackPositionCommandEvent *)event).positionTime;
        }
        nanoCallback(action, value);
        return MPRemoteCommandHandlerStatusSuccess;
    }];
    [nanoTargets addObject:target];
    command.enabled = NO;
}

void nanomusic_media_register(NanoMediaCallback callback) {
    NSCAssert(NSThread.isMainThread, @"Media commands require the main thread");
    if (nanoTargets) return;
    nanoCallback = callback;
    nanoTargets = [NSMutableArray new];
    MPRemoteCommandCenter *center = MPRemoteCommandCenter.sharedCommandCenter;
    NanoTarget(center.playCommand, "play");
    NanoTarget(center.pauseCommand, "pause");
    NanoTarget(center.togglePlayPauseCommand, "toggle");
    NanoTarget(center.stopCommand, "stop");
    NanoTarget(center.nextTrackCommand, "next");
    NanoTarget(center.previousTrackCommand, "previous");
    NanoTarget(center.changePlaybackPositionCommand, "seek");
    center.skipForwardCommand.enabled = NO;
    center.skipBackwardCommand.enabled = NO;
    center.changePlaybackRateCommand.enabled = NO;
    center.seekForwardCommand.enabled = NO;
    center.seekBackwardCommand.enabled = NO;
}

void nanomusic_media_update(const char *json) {
    @autoreleasepool {
        NSCAssert(NSThread.isMainThread, @"Now Playing requires the main thread");
        NSData *data = [[NSString stringWithUTF8String:json] dataUsingEncoding:NSUTF8StringEncoding];
        NSDictionary *state = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
        if (![state isKindOfClass:NSDictionary.class]) return;
        BOOL loaded = [state[@"hasAudio"] boolValue];
        MPRemoteCommandCenter *commands = MPRemoteCommandCenter.sharedCommandCenter;
        commands.playCommand.enabled = loaded;
        commands.pauseCommand.enabled = loaded;
        commands.togglePlayPauseCommand.enabled = loaded;
        commands.stopCommand.enabled = loaded;
        commands.nextTrackCommand.enabled = loaded && [state[@"canNext"] boolValue];
        commands.previousTrackCommand.enabled = loaded && [state[@"canPrevious"] boolValue];
        BOOL seekable = loaded && [state[@"duration"] doubleValue] > 0;
        commands.changePlaybackPositionCommand.enabled = seekable;
        // Music queues use previous/next track controls. Interval-skip commands
        // compete for the same system buttons; seeking remains on the timeline.
        commands.skipForwardCommand.enabled = NO;
        commands.skipBackwardCommand.enabled = NO;
        MPNowPlayingInfoCenter *center = MPNowPlayingInfoCenter.defaultCenter;
        if (!loaded) {
            center.nowPlayingInfo = nil;
            center.playbackState = MPNowPlayingPlaybackStateStopped;
            nanoArtwork = nil; nanoArtworkKey = nil;
            return;
        }
        BOOL playing = [state[@"playing"] boolValue];
        NSMutableDictionary *info = [NSMutableDictionary dictionary];
        info[MPMediaItemPropertyTitle] = state[@"title"] ?: @"";
        info[MPMediaItemPropertyArtist] = state[@"artist"] ?: @"";
        info[MPMediaItemPropertyAlbumTitle] = state[@"album"] ?: @"";
        info[MPMediaItemPropertyPlaybackDuration] = state[@"duration"] ?: @0;
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = state[@"position"] ?: @0;
        info[MPNowPlayingInfoPropertyPlaybackRate] = playing ? @1 : @0;
        info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = @1;
        info[MPNowPlayingInfoPropertyPlaybackQueueIndex] = state[@"queueIndex"] ?: @0;
        info[MPNowPlayingInfoPropertyPlaybackQueueCount] = state[@"queueCount"] ?: @0;
        info[MPNowPlayingInfoPropertyIsLiveStream] = @NO;
        info[MPNowPlayingInfoPropertyMediaType] = [state[@"video"] boolValue] ? @(MPNowPlayingInfoMediaTypeVideo) : @(MPNowPlayingInfoMediaTypeAudio);
        NSString *coverPath = [state[@"coverPath"] isKindOfClass:NSString.class] ? state[@"coverPath"] : @"";
        if (![nanoArtworkKey isEqualToString:coverPath]) {
            nanoArtworkKey = [coverPath copy]; nanoArtwork = nil;
            NSImage *image = coverPath.length ? [[NSImage alloc] initWithContentsOfFile:coverPath] : nil;
            if (image) nanoArtwork = [[MPMediaItemArtwork alloc] initWithBoundsSize:image.size requestHandler:^NSImage *(CGSize size) { return image; }];
        }
        if (nanoArtwork) info[MPMediaItemPropertyArtwork] = nanoArtwork;
        center.nowPlayingInfo = info;
        center.playbackState = playing ? MPNowPlayingPlaybackStatePlaying : MPNowPlayingPlaybackStatePaused;
    }
}
