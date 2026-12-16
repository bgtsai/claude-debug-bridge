[切換中文](README.zh-TW.md)

# Claude Debug Bridge

A Chrome extension that lets Claude use Chrome's debugging tools by itself. When something on a page breaks, Claude can check network requests, set breakpoints, read variables inside functions and record performance, instead of asking you to open DevTools and copy things back.

It works together with [Claude in Chrome](https://claude.com/chrome). This is a personal, unofficial project and isn't made or endorsed by Anthropic.

> [!IMPORTANT]
> While it's on, Claude can read the pages you have open in Chrome, including ones you're signed in to. Turn it on only when you need it, and turn it off afterwards. It's off by default and switches itself off after 12 hours.

## Install

1. Download [claude-debug-bridge.zip](https://github.com/bgtsai/claude-debug-bridge/releases/latest/download/claude-debug-bridge.zip) and unzip it into a folder you'll keep. Chrome loads the extension from that folder, so don't move or delete it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder.

To update, unzip the new version over the same folder, then click the reload icon on the extension's card.

After updating, ask Claude to confirm that the new version is really running. The version number alone isn't enough: it can be new while the background code is still old. On the control page, check that:

- Right after you turn it on, `minutesLeft` from `ping` is about 720.
- While it's on, an operation that doesn't exist, such as `__ccdbg('nope')`, fails with `No such operation: nope`.

If either is different, remove the extension, then click **Load unpacked** and choose the folder again.

## Use

1. Click the extension's toolbar icon. The badge shows **ON**. Click again to turn it off.
2. Ask Claude to debug the page, and point it to this README.

Claude opens the control page `https://example.com/claude-debug-bridge` in its own tab and runs the commands below there. The extension's own text follows Chrome's language: Traditional Chinese or English. Error messages are always in English.

### Commands (for Claude)

Run them with `javascript_tool` on the control page. Return only the fields you need, because long output gets cut off.

```js
await __ccdbg('ping')                               // version, on/off, minutes left (works while off)
await __ccdbg('tabs', { match: 'url or title' })    // find a tabId; at least 3 characters
await __ccdbg('attach', { tabId })
await __ccdbg('contexts', { tabId })                // execution contexts
await __ccdbg('send', { tabId, method, params })    // allowed methods: ALLOWED_METHODS in background.js
await __ccdbg('events', { tabId, prefix, clear })   // collected events
await __ccdbg('detach', { tabId })

// Network. Sign-in headers are masked and URLs keep only parameter names.
// Bodies and raw events are NOT masked.
await __ccdbg('network', { tabId })                          // start before the request happens
await __ccdbg('requests', { tabId, match, failed, limit })   // summary list
await __ccdbg('request', { tabId, requestId })               // one request: headers and data sent
await __ccdbg('body', { tabId, requestId, find, offset, length })

// Breakpoints. Lines start at 1. A paused page resumes by itself after 2 minutes, or on detach.
await __ccdbg('debug', { tabId })
await __ccdbg('scripts', { tabId, match })
await __ccdbg('source', { tabId, scriptId, find })           // or { line, around }
await __ccdbg('breakpoint', { tabId, scriptId, line, column, condition, reload })  // reload: true survives a page reload
await __ccdbg('paused', { tabId })
await __ccdbg('vars', { tabId, frame, match })               // variables inside functions
await __ccdbg('evalFrame', { tabId, frame, expression })
await __ccdbg('step', { tabId, kind })                       // over / into / out
await __ccdbg('resume', { tabId })
await __ccdbg('unbreak', { tabId, breakpointId })

// Performance
await __ccdbg('perfStart', { tabId })
await __ccdbg('perfStop', { tabId, limit })                  // slowest functions, long tasks, layout count
```

## Safety limits

- Off by default. It turns off after 12 hours or when Chrome restarts.
- Commands are accepted only from the control page. Other websites have no way in.
- `claude.ai`, `claude.com`, `anthropic.com` and `claudeusercontent.com` are always off limits. If a tab moves to one of them, the connection is dropped at once.
- It doesn't enter other extensions, except Tampermonkey, so userscripts can be debugged.

## Not supported

- Cross-site iframes and code running in Web Workers
- Requests sent by Tampermonkey's background page
- Browsers other than Chrome

## License

[MIT](LICENSE)
