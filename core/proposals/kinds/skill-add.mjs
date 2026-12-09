import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { shippedNames } from '../../audit/inventory.mjs';
import { KEBAB } from '../../lint/definitions.mjs';
import { personalRoot } from '../../personal/pack.mjs';
import { fileChange } from '../descriptor.mjs';
import { followUpRender, singleFile } from './_personal.mjs';
import { PROPOSAL_SCHEMA } from '../store.mjs';

function skillMeta(content) {
  const header = /^---\n([\s\S]*?)\n---\n/.exec(content);
  const field = (name) => (header ? new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(header[1])?.[1]?.trim().replace(/^["']|["']$/g, '') : undefined);
  return { name: field('name'), description: field('description') };
}

const skillFile = (name) => `skills/${name}/SKILL.md`;

// A new skill folder in the personal pack. The personal layer can add skills, never replace them.
export default {
  kind: 'skill-add',
  title: 'Personal skill',
  writeRoot: 'personal',
  // The folder comes from the frontmatter name; an unnamed draft is refused by validate().
  draft: ({ content }) => {
    const { name } = skillMeta(content);
    return [{ path: skillFile(name && KEBAB.test(name) ? name : 'unnamed'), content }];
  },
  validate(proposal, ctx) {
    ctx.checkFiles(proposal);
    const { content, path } = singleFile(proposal, ctx);
    const { name, description } = skillMeta(content);
    if (!name || !KEBAB.test(name)) ctx.refuse('a skill-add draft needs SKILL.md frontmatter with a kebab-case name');
    if (!description) ctx.refuse(`skill "${name}" has no description in its frontmatter`);
    if (shippedNames().skills.has(name)) ctx.refuse(`skill "${name}" collides with a core skill; the personal layer can add skills, never replace them`);
    if (existsSync(join(personalRoot(ctx.home), 'skills', name))) ctx.refuse(`personal skill "${name}" already exists`);
    // The skill folder comes from the validated content (covered by contentHash), never from the stored target alone.
    if (ctx.phase !== 'intake' && proposal.target?.skill !== name) ctx.refuse(`proposal ${proposal.id} targets skill "${proposal.target?.skill}" but its content names "${name}"`);
    if (proposal.schema === PROPOSAL_SCHEMA && path !== skillFile(name)) ctx.refuse(`the file ${path} is not where a skill-add proposal writes (${skillFile(name)})`);
    return { skill: name };
  },
  preview(proposal, ctx) {
    const { content } = singleFile(proposal, ctx);
    const { name } = skillMeta(content);
    const file = skillFile(name ?? 'unnamed');
    return {
      summary: `Add the skill ${name ?? '(unnamed)'} to your personal pack`,
      changes: [fileChange('create-file', file, content, `Create ${file}`)],
      undo: `Revert deletes ${file} (and the folder it created) if it is unchanged since accept; it refuses if you edited it.`,
      followUp: followUpRender,
    };
  },
  apply(proposal, ctx) {
    const { content } = singleFile(proposal, ctx);
    return { written: [ctx.personal.createFile(skillFile(skillMeta(content).name), content)] };
  },
  revert: (record, ctx) => ctx.undo(record),
};
