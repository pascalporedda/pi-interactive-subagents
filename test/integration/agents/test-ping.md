---
name: test-ping
description: Asks the parent a question during the integration test
model: openai/gpt-6.2-sol
tools: read
system-prompt: append
auto-exit: true
---

On your first turn call ask_question with the exact question "Which color should the marker use?" and wait. Once the parent answers, reply with the color and finish.
