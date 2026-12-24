import { Injectable } from '@nestjs/common';
import { type McpContext, Prompt } from '@nestjs/mcp';
import { ClsService } from 'nestjs-cls';
import * as z from 'zod';
import { CommentService } from '../comment/comment.service.js';
import { IssueService } from '../issue/issue.service.js';
import { userFromContext } from './user-from-context.js';

export const draftIssueReplySchema = z.object({
  issueId: z
    .uuid()
    .describe(
      'The issue id (UUID) inside the current organization, returned by list-open-issues or search-issues',
    ),
  instructions: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .describe('Optional extra instructions for the reply, such as the tone or points to cover'),
});

const person = (user: { name: string | null; email: string } | null) =>
  user ? (user.name ? `${user.name} <${user.email}>` : user.email) : 'Unassigned';

@Injectable()
export class PromptsMcpTools {
  constructor(
    private readonly issues: IssueService,
    private readonly comments: CommentService,
    private readonly cls: ClsService,
  ) {}

  @Prompt({
    name: 'draft-issue-reply',
    description:
      'Prepare a prompt to draft a reply to an issue as a comment. ' +
      'It reads the issue and its recent comments first and follows the project permissions of the token.',
    argsSchema: draftIssueReplySchema,
  })
  draftIssueReply(
    { issueId, instructions }: { issueId: string; instructions?: string },
    ctx: McpContext,
  ) {
    const user = userFromContext(ctx);

    return this.cls.run(async () => {
      this.cls.set('tenantId', user.tenantId);
      const [issue, comments] = await Promise.all([
        this.issues.findOne(user, issueId),
        this.comments.list(user, issueId, { page: 1, limit: 20 }),
      ]);
      const lines = [
        'Draft a reply to this issue as a comment.',
        '',
        `Issue: ${issue.key} - ${issue.title}`,
        `Status: ${issue.status}`,
        `Priority: ${issue.priority}`,
        `Reporter: ${person(issue.reporter)}`,
        `Assignee: ${person(issue.assignee)}`,
        '',
        'Description:',
        issue.description?.trim() || '(empty)',
        '',
        'Recent comments (oldest first):',
      ];
      const recent = [...comments.data].reverse();
      if (recent.length === 0) {
        lines.push('(none)');
      } else {
        for (const comment of recent) {
          lines.push(`- ${person(comment.author)}: ${comment.body}`);
        }
      }
      lines.push(
        '',
        'Write a clear, helpful and concise reply in the same language as the issue and its comments.',
        'Do not invent facts, links, dates or commitments that are not in the issue or the comments.',
        'Return only the comment text, without a subject line or a signature.',
      );
      if (instructions) lines.push('', `Extra instructions: ${instructions}`);

      return lines.join('\n');
    });
  }
}
