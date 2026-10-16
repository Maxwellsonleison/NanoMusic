#import <Foundation/Foundation.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

// WKWebView exposes messageHandlers to subframes even when Tauri initializes its
// JavaScript API in the main frame only. Check native frame identity before Wry
// receives a message; JavaScript flags, URL strings and invoke keys cannot forge it.
typedef void (*NanoIPCImplementation)(id, SEL, WKUserContentController *, WKScriptMessage *);
static NanoIPCImplementation nanoOriginalIPC;
static BOOL nanoIPCInstalled;
static NSUInteger nanoRejectedMessages;
static void NanoReceiveIPC(id receiver, SEL selector, WKUserContentController *controller, WKScriptMessage *message) {
    if (!message.frameInfo.isMainFrame) {
        if (++nanoRejectedMessages <= 4) NSLog(@"[NanoMusic IPC guard] rejected subframe transport");
        return;
    }
    nanoOriginalIPC(receiver, selector, controller, message);
}

bool nanomusic_install_ipc_frame_guard(void) {
    NSCAssert(NSThread.isMainThread, @"IPC guard requires the main thread");
    if (nanoIPCInstalled) return true;
    // objc2 qualifies class names with the module and crate version. Discover the
    // loaded delegate rather than baking a Wry patch version into the adapter.
    unsigned int count = 0;
    Class *classes = objc_copyClassList(&count);
    Class delegate = Nil;
    for (unsigned int index = 0; index < count; index++) {
        NSString *name = NSStringFromClass(classes[index]);
        if ([name containsString:@"::wry_web_view_delegate::WryWebViewDelegate"]) {
            if (delegate) { free(classes); return false; }
            delegate = classes[index];
        }
    }
    free(classes);
    Method method = delegate ? class_getInstanceMethod(delegate, @selector(userContentController:didReceiveScriptMessage:)) : NULL;
    if (!method) return false;
    nanoOriginalIPC = (NanoIPCImplementation)method_setImplementation(method, (IMP)NanoReceiveIPC);
    nanoIPCInstalled = nanoOriginalIPC != NULL;
    return nanoIPCInstalled;
}
