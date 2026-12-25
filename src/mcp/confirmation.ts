import type { McpContext } from '@nestjs/mcp';
import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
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
 * Asks the user to confirm a write action.
 * - With MCP elicitation: returns an input_required result; the client asks the
 *   user and retries the tool call with the answer.
 * - Without elicitation support: returns an error asking the model to get the
 *   user's confirmation and retry with confirm: true. When that flag is
 *   already true, returns null so the caller performs the write.
 * Returns null when the user confirmed, or the result to send back otherwise.
 */
export function confirmAction(
  ctx: McpContext,
  message: string,
  confirmedByArgument = false,
): InputRequiredResult | CallToolResult | null {
  const responses = ctx.server.mcpReq.inputResponses;
  const answer = inputResponse(responses, 'confirm');

  if (answer.kind === 'elicit') {
    if (answer.action !== 'accept') return declined();
    const content = acceptedContent(responses, 'confirm', confirmationSchema);
    if (content?.confirm === true) return null;
    return declined();
  }

  if (!clientSupportsElicitation(ctx)) {
    if (confirmedByArgument) return null;
    return confirmationRequired();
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

/** True when the request declares form-mode MCP elicitation support. */
export function clientSupportsElicitation(ctx: McpContext): boolean {
  const capabilities = declaredClientCapabilities(ctx);
  if (!capabilities) return false;
  const elicitation = capabilities.elicitation;
  if (typeof elicitation !== 'object' || elicitation === null) return false;
  const modes = elicitation as Record<string, unknown>;
  // A bare `elicitation: {}` means form support; when modes are declared
  // explicitly, form must be present.
  return 'form' in modes || !('url' in modes);
}

function declaredClientCapabilities(
  ctx: McpContext,
): Record<string, unknown> | undefined {
  const server = ctx.server as unknown as
    | {
        mcpReq?: { envelope?: Record<string, unknown> };
        getClientCapabilities?: () => unknown;
      }
    | undefined;
  if (!server) return undefined;
  const fromEnvelope = server.mcpReq?.envelope?.[CLIENT_CAPABILITIES_META_KEY];
  if (isObject(fromEnvelope)) return fromEnvelope;
  if (typeof server.getClientCapabilities === 'function') {
    const declared = server.getClientCapabilities();
    if (isObject(declared)) return declared;
  }
  return undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function confirmationRequired(): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text:
          'This action changes data and needs confirmation from the user. ' +
          'The client does not support MCP elicitation, so no changes were made. ' +
          'Ask the user to confirm the action, then call this tool again with the same ' +
          'arguments and set confirm to true.',
      },
    ],
    isError: true,
  };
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
