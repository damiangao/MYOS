# MYOS

**Turn what one person did once into a practice that improves itself.**

MYOS is a local agent control surface — not another chat client. It records work as measurable
trajectories, then uses them to answer a harder question: did this change actually make things
better? The goal is personal RSI: freeze experience, and let evidence rather than intuition decide
what stays.

> **Status: early, used by its author.** Daily agent basics (TUI, tools, multi-turn, abort, session
> resume, skills, memory) run today; they are being validated against real work. Turning trajectories
> into reusable recipes has not started.
> Chinese version: [README.md](README.md)

## Why another agent CLI

Existing agents are good at *this one task*. MYOS cares about the **second time**:

- after you have done something three times, can it become a reusable practice
- after you change that practice, did it improve or merely change
- is the improvement bigger than the noise

So every action becomes an event, every change needs an assertion, and measurement decides whether it
is kept or rolled back. An "optimisation" without measurement is not an optimisation.

## Quick start

```bash
git clone https://github.com/damiangao/MYOS.git
cd MYOS
npm install
npm link            # then `myos` works from any project directory

cd ~/your-project   # cwd is the workspace, same as pi
myos                # interactive TUI
```

Node ≥ 24 only. The default `weak` tier is `meta/muse-ember-1.1:free` (OpenRouter free tier) and `strong` is `gpt-6.3-astra`; if a key is missing, startup tells you which one.

```bash
myos --plain        # long-lived REPL without TUI (pipes, remote, debugging)
myos chat "..."     # one-shot run, does not inherit the previous session
myos ls             # projects and sessions at a glance
myos state          # machine section of STATE.md
myos feedback       # review recorded judgements
```

## In-session commands

| Command | Purpose |
|---|---|
| `/init` | let the agent read the repo and write `AGENTS.md` from what it actually read |
| `/model [name]` | switch model; without an argument lists tiers, named models, `provider/model` |
| `/thinking [level]` | show or set the thinking level, validated against the current model |
| `/new` `/resume <n>` | new session / switch session |
| `/reload` | reload extensions and skills |
| `/trust` | remember this directory's project trust |
| `/note <text>` | record a judgement, bound to the most recent run |
| `/exit` | quit |

## Configuring models

`profiles/default.yaml` maps tiers to concrete models; recipes name tiers, never model ids:

```yaml
tiers:
  weak:
    provider: openrouter
    model: meta/muse-ember-1.1:free
    thinking: max          # default thinking level for new sessions
  strong:
    provider: nexus-codex
    model: gpt-6.3-astra
    baseUrl: https://…/codex_pro
    contextWindow: 272000  # above this the relay bills at the higher tier (astra tiers like sol)
    thinking: low
```

Keys never enter the repo: MYOS reads the env var named by `apiKeyEnv`, then `~/.pi/agent/auth.json`.

## Docs

- [Design](docs/DESIGN.md) — thesis, scope, concept model, architecture, roadmap
- [Working agreement](docs/WORKING-AGREEMENT.md) — what a loop is, who owns assertions, stage gates
- [Recipe format](docs/spec/recipe-format.md) · [Event model](docs/spec/event-model.md) · [Harness](docs/spec/harness.md)
- [Parity review vs pi](docs/reviews/pi-parity.md) — what is borrowed, what is owned
- [Trial checklist](docs/reviews/trial-checklist.md) — what counts as "basic capability is enough"

## Relationship to pi

The bottom layer uses `pi-ai` (model calls) and `pi-durable` (session state and tasks) instead of
re-implementing them. MYOS owns the policy layer: system prompt, tool set, permissions, compaction,
tiers, measurement. **Only what you own can be changed by measurement.** The `pi` CLI stays as a
control arm: the same tasks run on both, compared on score and cost.

## License

MIT
