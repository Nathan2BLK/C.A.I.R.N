#!/usr/bin/env node

import { main } from './cairn.mjs';

process.exitCode = await main(['brain', ...process.argv.slice(2)]);
