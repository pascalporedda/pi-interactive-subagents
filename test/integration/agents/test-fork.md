---
name: test-fork
description: Fork the test session and report the child session file
model: openai/gpt-6.2-sol
tools: bash
system-prompt: append
session-mode: fork
auto-exit: true
---

You are the child in a fork test. Write the value of your PI_SUBAGENT_SESSION variable to the requested file inside the current test directory using bash. Then finish.
