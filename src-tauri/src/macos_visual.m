#import <AppKit/AppKit.h>

typedef void (*NanoVisualCallback)(const char *);
static NanoVisualCallback nanoVisualCallback;
static __weak NSWindow *nanoVisualWindow;
static NSMutableArray *nanoVisualObservers;

static void NanoVisualPublish(void) {
    NSCAssert(NSThread.isMainThread, @"Visual state requires the AppKit main thread");
    if (!nanoVisualCallback) return;
    NSWindow *window = nanoVisualWindow;
    BOOL visible = window.isVisible && !window.isMiniaturized && !NSApp.hidden &&
        (window.occlusionState & NSWindowOcclusionStateVisible) != 0;
    BOOL lowPower = NO;
    if (@available(macOS 12.0, *)) lowPower = NSProcessInfo.processInfo.lowPowerModeEnabled;
    NSDictionary *state = @{
        @"visible": @(visible),
        @"reduceMotion": @(NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion),
        @"lowPower": @(lowPower),
        @"scaleFactor": @(window ? window.backingScaleFactor : 1.0)
    };
    NSData *data = [NSJSONSerialization dataWithJSONObject:state options:0 error:NULL];
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    nanoVisualCallback(json.UTF8String);
}

static void NanoVisualObserve(NSNotificationCenter *center, NSNotificationName name, id object) {
    id token = [center addObserverForName:name object:object queue:NSOperationQueue.mainQueue
        usingBlock:^(NSNotification *notification) { (void)notification; NanoVisualPublish(); }];
    [nanoVisualObservers addObject:token];
}

void nanomusic_visual_register(void *nativeWindow, NanoVisualCallback callback) {
    NSCAssert(NSThread.isMainThread, @"Visual observers require the AppKit main thread");
    if (nanoVisualObservers) return;
    nanoVisualWindow = (__bridge NSWindow *)nativeWindow;
    nanoVisualCallback = callback;
    nanoVisualObservers = [NSMutableArray new];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    for (NSNotificationName name in @[NSWindowDidChangeOcclusionStateNotification,
        NSWindowDidMiniaturizeNotification, NSWindowDidDeminiaturizeNotification,
        NSWindowDidChangeBackingPropertiesNotification]) {
        NanoVisualObserve(center, name, nanoVisualWindow);
    }
    for (NSNotificationName name in @[NSApplicationDidHideNotification, NSApplicationDidUnhideNotification])
        NanoVisualObserve(center, name, NSApp);
    NanoVisualObserve(NSWorkspace.sharedWorkspace.notificationCenter,
        NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification, nil);
    if (@available(macOS 12.0, *)) NanoVisualObserve(center, NSProcessInfoPowerStateDidChangeNotification, nil);
    NanoVisualPublish();
}
