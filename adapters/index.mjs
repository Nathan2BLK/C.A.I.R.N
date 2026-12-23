import { claudeCodeAdapter } from './claude-code/index.mjs';
import { codexAdapter } from './codex/index.mjs';
import { copilotAdapter } from './copilot/index.mjs';
import { kiroAdapter } from './kiro/index.mjs';
import { vscodeAdapter } from './vscode/index.mjs';

// The adapters `cairn install` renders, in install order. One list, so a new tool is wired once.
export const INSTALL_ADAPTERS = Object.freeze([copilotAdapter, vscodeAdapter, kiroAdapter, claudeCodeAdapter, codexAdapter]);
// The adapters whose rendered files the context budget measures (core/check/budget.mjs BUDGET_HARNESSES).
export const BUDGET_ADAPTERS = Object.freeze([copilotAdapter, kiroAdapter, claudeCodeAdapter]);
