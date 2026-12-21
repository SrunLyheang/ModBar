# ModBar

A Claude Code mod that adds one bar above your prompt box.

```
◑ ctx 42%   ◕ 5h 64%   ○ 7d 12%   ♨ cache warm 42m          [ Master prompt ]
```

- **Rings**: how full your context window is, and how much of your 5-hour and 7-day usage limits you have used. Green under 50%, amber under 80%, red from 80%. A dash means Claude Code has no figure yet (before the first reply, or when you are not on a subscription).
- **Prompt cache**: `warm` with the minutes left, or `cold`. The time comes from Claude Code itself, so it follows your real cache lifetime (1 hour, or 5 minutes on some setups). It counts down on its own.
- **Master prompt**: turns a rough brain-dump in your prompt box into a short, clean prompt: duplicates merged, grouped into goals. If something is unclear, it first asks you questions right in the prompt box. Nothing is sent until you send it.

The bar only reads Claude Code's own numbers. It makes no model calls. Only a press of **Master prompt** calls the model.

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

If the repository is private, your machine needs a git login for GitHub first (an SSH key, or `gh auth login` then `gh auth setup-git`).

### Try it from a local copy

```
git clone https://github.com/srunlyheang/modbar.git
claude --plugin-dir ./modbar
```

## Using Master prompt

1. Type what you want in the prompt box, in any order. Repeats are fine.
2. Press **Master prompt** (Desktop: click it; terminal: click it, or `ctrl+x tab` to focus the bar, then `m`).
3. If Claude is unsure about something, questions appear under your text:
   ```
   ── Master prompt questions ── answer after each →, then press Master prompt again
   1. Web or mobile login?
   → web
   2. Dark mode for the whole app?
   → yes
   ```
   Type your answers after each `→` and press **Master prompt** again. A blank answer is fine: Claude picks something sensible and notes it as `Assumed:`.
4. You get a simple prompt, then read it and send:
   ```
   Goals:
   1. Fix the web login bug.
   2. Add dark mode to the whole app.
   Details:
   - ...
   ```

If nothing is unclear, step 3 is skipped. **Undo** (`u`) goes back one step. Press **Master prompt** while it runs to cancel; if you type while it runs, your text is kept.

## Settings

Run `/config` and look for **modbar**:

| Setting | Default | What it does |
| --- | --- | --- |
| Master prompt reads the conversation | on | Rewrites with this chat's context, using your session's model and its warm prompt cache. Off: rewrites the draft alone. |
| Master prompt model | `opus` | Model used when the rewrite does not read the conversation (and for the first prompt of a session). |

Hide the bar any time with `ctrl+x ctrl+a` (or the `[-]` beside it).

## Develop

```
claude plugin validate .
claude plugin test .
```
