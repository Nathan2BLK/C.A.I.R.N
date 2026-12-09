import { fileChange } from '../descriptor.mjs';
import { expectPath, followUpRender, singleFile } from './_personal.mjs';

// A note kept in the personal pack; revert deletes it while it is unchanged.
export default {
  kind: 'note',
  title: 'Personal note',
  writeRoot: 'personal',
  draft: ({ content }) => [{ path: 'notes/{id}.md', content }],
  validate(proposal, ctx) {
    ctx.checkFiles(proposal);
    expectPath(proposal, ctx, `notes/${proposal.id}.md`);
    return {};
  },
  preview(proposal, ctx) {
    const { content } = singleFile(proposal, ctx);
    const file = `notes/${proposal.id}.md`;
    return {
      summary: 'Keep a note in your personal pack',
      changes: [fileChange('create-file', file, content, `Create ${file}`)],
      undo: `Revert deletes ${file} if it is unchanged since accept; it refuses if you edited it.`,
      followUp: followUpRender,
    };
  },
  apply(proposal, ctx) {
    return { written: [ctx.personal.createFile(`notes/${proposal.id}.md`, singleFile(proposal, ctx).content)] };
  },
  revert: (record, ctx) => ctx.undo(record),
};
