// Approval test fixture adapted from Pi's official examples/extensions/hello.ts (MIT).

export default function registerHello(pi) {
  pi.registerTool({
    name: 'pi_hello',
    label: 'Hello',
    description: 'Greet someone by name',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async execute(_toolCallId, { name }) {
      return {
        content: [{ type: 'text', text: `Hello, ${name}!` }],
        details: { greeted: name },
      };
    },
  });
}
