import { fileChange } from '../descriptor.mjs';
import { expectPath, followUpRender, singleFile } from './_personal.mjs';

const FILE = 'instructions.md';

// A delimited block appended to the personal instructions.md; revert removes exactly that block.
export default {
  kind: 'instruction-add',
  title: 'Personal rule',
  writeRoot: 'personal',
  draft: ({ content }) => [{ path: FILE, content }],
  validate(proposal, ctx) {
    ctx.checkFiles(proposal);
    expectPath(proposal, ctx, FILE);
    return {};
  },
  preview(proposal, ctx) {
    const { content } = singleFile(proposal, ctx);
    return {
      summary: 'Add a rule to your personal instructions',
      changes: [fileChange('append-block', FILE, content, `Append this text as a marked block at the end of ${FILE}`)],
      undo: `Revert removes exactly that block and leaves every other byte of ${FILE} as it was; it refuses if the block was edited since.`,
      followUp: followUpRender,
    };
  },
  apply(proposal, ctx) {
    return { written: [ctx.personal.appendBlock(FILE, singleFile(proposal, ctx).content)] };
  },
  revert: (record, ctx) => ctx.undo(record),
};
