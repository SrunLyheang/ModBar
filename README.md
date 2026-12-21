# ModBar

A Claude Code mod that adds one bar above your prompt box.

```
◑ ctx 42%   ◕ 5h 64%   ○ 7d 12%   ♨ cache warm 42m          [ Master prompt ] (optional)
```

- **Rings**: how full your context window is, and how much of your 5-hour and 7-day usage limits you have used. Green under 50%, amber under 80%, red from 80%. A dash means Claude Code has no figure yet (before the first reply, or when you are not on a subscription).
- **Prompt cache**: `warm` with the minutes left, or `cold`. The time comes from Claude Code itself, so it follows your real cache lifetime (1 hour, or 5 minutes on some setups). It counts down on its own.
- **Warnings** (on by default): holds a prompt back once when you are close to a usage limit or your context is very large. Press Enter again to send.
- **Master prompt** (off by default): one press turns a rough brain-dump in your prompt box into a short prompt in plain words, with repeats removed. Nothing is sent until you send it.

The bar only reads Claude Code's own numbers. It makes no model calls. **Master prompt** is off by default; turn it on in `/config`. Each press is one model call and uses tokens (from your usage limits). Off, the button is hidden and nothing calls the model.

Works in the terminal (rings drawn as `○ ◔ ◑ ◕ ●`) and in the Desktop app (rings drawn as real donuts). Also draws in VS Code and the mobile apps.

## Install

In a Claude Code terminal session, type:

```
/plugin install modbar --marketplace srunlyheang/modbar
```

Answer `y` to add the marketplace, then pick the **user** scope. The bar shows up right away.

From a shell instead:

```
claude plugin install modbar --marketplace srunlyheang/modbar
```

**Desktop app**: a mod installed from the terminal at the user scope also loads in the Desktop app's local sessions. Or, in the Desktop app: click **+** next to the prompt box → **Plugins** → **Add marketplace** `srunlyheang/modbar` → **Add plugin**.

### Try it from a local copy

```
git clone https://github.com/srunlyheang/modbar.git
claude --plugin-dir ./modbar
```

## Auto-update

Turn on auto-update once, in a Claude Code session:

`/plugin` → **Marketplaces** → **modbar** → **Enable auto-update**

Claude Code then checks for a new ModBar version each time it starts. A new version arrives only when its version number changes.

To update by hand instead:

```
claude plugin marketplace update modbar
claude plugin update modbar@modbar
```

Restart Claude Code after updating.

## Using Master prompt

Turn it on first: `/config` → **modbar** → **Show Master prompt button**.

1. Type what you want in the prompt box, in any order. Repeats are fine.
2. Press **Master prompt** (Desktop: click it; terminal: click it, or `ctrl+x tab` to focus the bar, then `m`).
3. Your text is replaced with a short, plain prompt. Read it, then send:
   ```
   Fix the login bug on the web app and add dark mode to the whole app.
   ```
   Several separate tasks get a short `-` list under the first line.

**Undo** (`u`) puts your draft back. Press **Master prompt** while it runs to cancel; if you type while it runs, your text is kept.

## Settings

Run `/config` and look for **modbar**:

| Setting | Default | What it does |
| --- | --- | --- |
| Limit and context warnings | on | Holds a big prompt back once when your 5-hour or 7-day limit is at 90% or more, and any prompt once context passes 300k tokens (a reminder to hand off). Press Enter again to send. No model calls. |
| Show Master prompt button | off | Shows the Master prompt button. Each press is one model call and uses tokens. Off: no button, no model calls. |
| Master prompt reads the conversation | on | Rewrites with this chat's context, using your session's model and its warm prompt cache. Off: rewrites the draft alone. |
| Master prompt model | `opus` | Model used when the rewrite does not read the conversation (and for the first prompt of a session). |

Hide the bar any time with `ctrl+x ctrl+a` (or the `[-]` beside it).

## Develop

```
claude plugin validate .
claude plugin test .
```

## License

MIT. See [LICENSE](LICENSE).
