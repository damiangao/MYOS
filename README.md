# MYOS

A Personal Agent OS — persistent memory, autonomous agents, extensible skills, and workflows in one self-hosted runtime.

> **Status: design, not code.**
> The core thesis: a workflow that can't be measured can't be improved. MYOS makes every change to a
> workflow a testable experiment — *did it get better, by how much, and which edit did it*.

## Design

- [Design](docs/DESIGN.md) — thesis, scope, concept model, architecture, roadmap
- [Workflow format spec](docs/spec/workflow-format.md) — `.flow.yaml` v0
- [Compare & attribution protocol](docs/spec/attribution.md) — noise floor → significance → ablation/Shapley → interpretation

## Requirements (v0)

- Node ≥ 22, macOS (Apple silicon first)
- Zero native dependencies, zero external services
- Local models over any OpenAI-compatible endpoint (Ollama, LM Studio, mlx-lm, vLLM)

## License

MIT
