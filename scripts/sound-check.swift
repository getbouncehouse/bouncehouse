// Whether macOS tells an app of the sound a page makes: the recorder asks it
// whether a pane is playing (docs/specs/family-data.md -> "Undecided").
// On a Mac with Xcode's command line tools, and the sound on:
//
//   swift scripts/sound-check.swift
//
// It opens a window for about 40 seconds, plays a quiet tone in turn by Web
// Audio, by an <audio> element, and by the same element muted, and prints what
// WKWebView said each second. It sends nothing anywhere.
import AppKit
import WebKit

let page = """
<!doctype html><meta charset="utf-8"><title>Sound check</title>
<body style="font: 20px system-ui; margin: 40px"><p id="now">Starting</p>
<script>
let context = null, oscillator = null, element = null;
// One second of a 440 Hz tone, as a WAV file.
function wav() {
  const rate = 8000, data = new DataView(new ArrayBuffer(44 + rate * 2));
  const text = (at, s) => [...s].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); data.setUint32(4, 36 + rate * 2, true); text(8, 'WAVEfmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true);
  data.setUint16(32, 2, true); data.setUint16(34, 16, true);
  text(36, 'data'); data.setUint32(40, rate * 2, true);
  for (let i = 0; i < rate; i++) data.setInt16(44 + i * 2, 3000 * Math.sin(2 * Math.PI * 440 * i / rate), true);
  return URL.createObjectURL(new Blob([data], { type: 'audio/wav' }));
}
function step(name) {
  document.getElementById('now').textContent = name;
  if (oscillator) { oscillator.stop(); oscillator = null; context.close(); context = null; }
  if (element) { element.pause(); element.remove(); element = null; }
  if (name === 'Web Audio') {
    context = new AudioContext();
    oscillator = context.createOscillator();
    const gain = context.createGain();
    gain.gain.value = 0.1;
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    context.resume();
  } else if (name.startsWith('audio element')) {
    element = document.createElement('audio');
    element.src = wav();
    element.loop = true;
    element.muted = name.endsWith('muted');
    document.body.append(element);
    element.play().catch((e) => { document.getElementById('now').textContent += ': ' + e.name; });
  }
}
function report() {
  if (context) return 'the page says its context is ' + context.state;
  if (element) return 'the page says it is ' + (element.paused ? 'paused' : 'playing');
  return 'the page plays nothing';
}
</script>
"""

final class Check: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    let steps = ["nothing", "Web Audio", "nothing", "audio element", "nothing", "audio element, muted", "nothing"]
    let secondsEach = 5
    var seconds = 0
    var window: NSWindow!
    var webView: WKWebView!

    func applicationDidFinishLaunching(_ notification: Notification) {
        let configuration = WKWebViewConfiguration()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 480, height: 200), configuration: configuration)
        webView.navigationDelegate = self
        window = NSWindow(contentRect: webView.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Sound check"
        window.contentView = webView
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        print("macOS \(ProcessInfo.processInfo.operatingSystemVersionString)")
        webView.loadHTMLString(page, baseURL: URL(string: "https://sound-check.invalid/"))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in self.tick() }
    }

    func tick() {
        let index = seconds / secondsEach
        if index >= steps.count {
            print("Done. Did you hear a tone twice: once for Web Audio, once for the audio element?")
            NSApp.terminate(nil)
            return
        }
        let name = steps[index]
        if seconds % secondsEach == 0 {
            webView.evaluateJavaScript("step('\(name)')", completionHandler: nil)
        } else {
            webView.evaluateJavaScript("report()") { said, _ in
                self.webView.requestMediaPlaybackState { state in
                    let names = ["none", "playing", "paused", "suspended"]
                    let heard = names.indices.contains(state.rawValue) ? names[state.rawValue] : "\(state.rawValue)"
                    print("\(name): WKWebView says \(heard); \(said as? String ?? "no answer")")
                }
            }
        }
        seconds += 1
    }
}

let app = NSApplication.shared
let check = Check()
app.setActivationPolicy(.regular)
app.delegate = check
app.run()
