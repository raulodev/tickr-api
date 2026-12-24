import type { McpContext } from '@nestjs/mcp';
import {
  acceptedContent,
  inputRequired,
  inputResponse,
  type CallToolResult,
  type InputRequiredResult,
} from '@modelcontextprotocol/server';
import * as z from 'zod';

const confirmationSchema = z.object({
  confirm: z
    .boolean()
    .describe('Set to true to confirm this action, or false to cancel it'),
});

/**
 * Asks the user to confirm a write action through MCP elicitation.
 * Returns null when the user confirmed, or the result to send back otherwise.
 * On the first call it returns an input_required result; the client asks the
 * user and retries the tool call with the answer.
 */
export function confirmAction(
  ctx: McpContext,
  message: string,
): InputRequiredResult | CallToolResult | null {
  const responses = ctx.server.mcpReq.inputResponses;
  const answer = inputResponse(responses, 'confirm');

  if (answer.kind === 'elicit') {
    if (answer.action !== 'accept') return declined();
    const content = acceptedContent(responses, 'confirm', confirmationSchema);
    if (content?.confirm === true) return null;
    return declined();
  }

  return inputRequired({
    inputRequests: {
      confirm: inputRequired.elicit({
        message,
        requestedSchema: confirmationSchema,
      }),
    },
  });
}

function declined(): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: 'The user did not confirm this action. No changes were made.',
      },
    ],
    isError: true,
  };
}
