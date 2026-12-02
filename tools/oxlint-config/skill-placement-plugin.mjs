// #792 (ADR-041): evals and tests of a skill live in the skill's own folder.
// A skill folder is `.skills/next/` or `.skills/<group>/<name>/`; a file there sits at least one level below it.
const inSkillFolder = /\/\.skills\/(?:next|[^/]+\/[^/]+)\/.+$/
const underSkills = /\/\.skills\//

export default {
  meta: { name: 'pair-placement' },
  rules: {
    'eval-test-in-skill-folder': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          violation:
            'Move this {{kind}} into the skill folder (.skills/<group>/<name>/). See ADR-041.',
        },
      },
      create(context) {
        const file = context.filename.replace(/\\/g, '/')
        const kind = /\.eval\.[^/]+$/.test(file)
          ? 'eval'
          : /\.(?:test|spec)\.[^/]+$/.test(file) && underSkills.test(file)
            ? 'test'
            : undefined
        if (!kind || (underSkills.test(file) && inSkillFolder.test(file))) return {}
        return {
          Program(node) {
            context.report({ node, messageId: 'violation', data: { kind } })
          },
        }
      },
    },
  },
}
