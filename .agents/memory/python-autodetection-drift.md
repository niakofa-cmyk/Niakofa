---
name: Workspace Python auto-detection
description: Prevent accidental runtime configuration changes in this Node.js workspace.
---

Invoking the system Python in this Node.js workspace can trigger Replit auto-detection and add a Python provider to `.replit`.

**Why:** The automatic detection changed the project run configuration even though the task did not involve Python.

**How to apply:** Prefer the repository's Node.js and pnpm tools. After any Python invocation, inspect `.replit` for unintended provider changes and restore only accidental changes through the approved configuration flow.
