import { getPrisma, tenantWhere } from '@oma/db';
import { DomainError, newId } from '@oma/domain';
import { classifySentiment } from './sentiment';
import { tryPlatformReply } from './platform-reply';
import { deletePlatformComment, hidePlatformComment } from './platform-message-actions';
import { enqueueInboxSync } from './enqueue-inbox';
import { generateInboxDraft } from '../ai/content-generation.service';

type Platform = 'META_FB' | 'META_IG' | 'TIKTOK' | 'LINKEDIN' | 'X' | 'WHATSAPP';
type ConvType = 'DIRECT_MESSAGE' | 'POST_COMMENT' | 'DARK_COMMENT' | 'MENTION';
type Status = 'UNREAD' | 'OPEN' | 'PENDING' | 'CLOSED';
type Sentiment = 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';

export type InboxCategory = 'comments' | 'dms';

export type ListConversationsQuery = {
  platform?: Platform;
  status?: Status;
  type?: ConvType;
  /** Planable-style split: Comments vs DMs (overrides `type` when set). */
  category?: InboxCategory;
  sentiment?: Sentiment;
  assignedTo?: string;
  /** when true, only unassigned */
  unassigned?: boolean;
  /** when true, last message is inbound (needs a reply). */
  unanswered?: boolean;
  brandId?: string;
  priority?: boolean;
  tag?: string;
  q?: string;
  page?: number;
  limit?: number;
};

function previewOf(text: string, max = 140) {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

function parseTags(tagsJson: string | null | undefined): string[] {
  try {
    const v = JSON.parse(tagsJson || '[]');
    return Array.isArray(v) ? v.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function mapConv(c: {
  id: string;
  platform: string;
  type: string;
  status: string;
  sentiment: string | null;
  assignedToUserId: string | null;
  participantName: string | null;
  participantAvatar: string | null;
  lastMessageAt: Date;
  lastMessagePreview: string | null;
  messageCount: number;
  unreadCount: number;
  subject: string | null;
  brandId: string | null;
  priority: boolean;
  tagsJson: string;
  socialPageId: string | null;
  firstResponseAt: Date | null;
  closedAt: Date | null;
  metadataJson?: string | null;
  lastMessageDirection?: string | null;
}) {
  return {
    id: c.id,
    platform: c.platform,
    type: c.type,
    status: c.status,
    sentiment: c.sentiment,
    assignedToUserId: c.assignedToUserId,
    participantName: c.participantName,
    participantAvatar: c.participantAvatar,
    lastMessageAt: c.lastMessageAt.toISOString(),
    lastMessagePreview: c.lastMessagePreview,
    messageCount: c.messageCount,
    unreadCount: c.unreadCount,
    subject: c.subject,
    brandId: c.brandId,
    priority: c.priority,
    tags: parseTags(c.tagsJson),
    socialPageId: c.socialPageId,
    firstResponseAt: c.firstResponseAt?.toISOString() ?? null,
    closedAt: c.closedAt?.toISOString() ?? null,
    metadataJson: c.metadataJson ?? null,
    lastMessageDirection: c.lastMessageDirection ?? null,
  };
}

export class InboxService {
  async stats(tenantId: string, brandId?: string) {
    const brandScope = brandId ? { brandId } : {};
    const base = tenantWhere(tenantId, brandScope);
    // One groupBy replaces five status counts (total = sum of statuses).
    const [byStatus, priority, unassigned, unanswered] = await Promise.all([
      getPrisma().inboxConversation.groupBy({
        by: ['status'],
        where: base,
        _count: { _all: true },
      }),
      getPrisma().inboxConversation.count({
        where: tenantWhere(tenantId, { ...brandScope, priority: true }),
      }),
      getPrisma().inboxConversation.count({
        where: tenantWhere(tenantId, {
          ...brandScope,
          assignedToUserId: null,
          status: { not: 'CLOSED' },
        }),
      }),
      getPrisma().inboxConversation.count({
        where: tenantWhere(tenantId, {
          ...brandScope,
          lastMessageDirection: 'INBOUND',
          status: { in: ['UNREAD', 'OPEN', 'PENDING'] },
        }),
      }),
    ]);
    const countOf = (status: string) =>
      byStatus.find((r: { status: string }) => r.status === status)?._count._all ?? 0;
    return {
      total: byStatus.reduce(
        (sum: number, r: { _count: { _all: number } }) => sum + r._count._all,
        0,
      ),
      unread: countOf('UNREAD'),
      open: countOf('OPEN'),
      pending: countOf('PENDING'),
      closed: countOf('CLOSED'),
      priority,
      unassigned,
      unanswered,
    };
  }

  async listConversations(tenantId: string, q: ListConversationsQuery) {
    const page =
      Number.isFinite(q.page) && (q.page as number) > 0 ? Math.floor(q.page as number) : 1;
    const limit =
      Number.isFinite(q.limit) && (q.limit as number) > 0
        ? Math.min(100, Math.floor(q.limit as number))
        : 30;
    const categoryTypes =
      q.category === 'dms'
        ? ({ type: 'DIRECT_MESSAGE' } as const)
        : q.category === 'comments'
          ? ({ type: { in: ['POST_COMMENT', 'DARK_COMMENT', 'MENTION'] as ConvType[] } } as const)
          : {};

    const where = tenantWhere(tenantId, {
      ...(q.brandId ? { brandId: q.brandId } : {}),
      ...(q.platform ? { platform: q.platform } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.category ? categoryTypes : q.type ? { type: q.type } : {}),
      ...(q.sentiment ? { sentiment: q.sentiment } : {}),
      ...(q.priority === true ? { priority: true } : {}),
      ...(q.unassigned ? { assignedToUserId: null } : {}),
      ...(q.unanswered
        ? {
            lastMessageDirection: 'INBOUND',
            status: { in: ['UNREAD', 'OPEN', 'PENDING'] as Status[] },
          }
        : {}),
      ...(q.assignedTo ? { assignedToUserId: q.assignedTo } : {}),
      ...(q.tag
        ? {
            tagsJson: { contains: q.tag },
          }
        : {}),
      ...(q.q
        ? {
            OR: [
              { participantName: { contains: q.q, mode: 'insensitive' as const } },
              { lastMessagePreview: { contains: q.q, mode: 'insensitive' as const } },
              { subject: { contains: q.q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    });

    const [total, rows] = await Promise.all([
      getPrisma().inboxConversation.count({ where }),
      getPrisma().inboxConversation.findMany({
        where,
        orderBy: [{ priority: 'desc' }, { lastMessageAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        // mapConv fields only (drops externalThreadId/participantExtId/etc).
        select: {
          id: true,
          platform: true,
          type: true,
          status: true,
          sentiment: true,
          assignedToUserId: true,
          participantName: true,
          participantAvatar: true,
          lastMessageAt: true,
          lastMessagePreview: true,
          messageCount: true,
          unreadCount: true,
          subject: true,
          brandId: true,
          priority: true,
          tagsJson: true,
          socialPageId: true,
          firstResponseAt: true,
          closedAt: true,
          metadataJson: true,
          lastMessageDirection: true,
        },
      }),
    ]);

    return { page, limit, total, items: rows.map(mapConv) };
  }

  async getConversation(tenantId: string, id: string) {
    const c = await getPrisma().inboxConversation.findFirst({
      where: tenantWhere(tenantId, { id }),
    });
    if (!c) throw new DomainError('NOT_FOUND', 'Conversation not found', 404, 'errors.not_found');

    const [messages, notes] = await Promise.all([
      // Latest 200 (reversed to chronological below): oldest-500 both bloated
      // the payload and hid recent messages in long conversations.
      getPrisma().inboxMessage.findMany({
        where: { conversationId: id },
        orderBy: { createdAt: 'desc' },
        take: 200,
        select: {
          id: true,
          direction: true,
          senderName: true,
          senderAvatar: true,
          senderExternalId: true,
          content: true,
          mediaUrlsJson: true,
          rawPayloadJson: true,
          parentMessageId: true,
          externalMessageId: true,
          createdAt: true,
        },
      }),
      getPrisma().inboxInternalNote.findMany({
        where: { conversationId: id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: { id: true, authorUserId: true, content: true, createdAt: true },
      }),
    ]);

    if (c.unreadCount > 0 || c.status === 'UNREAD') {
      await getPrisma().inboxConversation.update({
        where: { id },
        data: {
          unreadCount: 0,
          status: c.status === 'UNREAD' ? 'OPEN' : c.status,
        },
      });
    }

    messages.reverse();
    notes.reverse();
    const byExternalId = new Map(
      messages
        .filter((row) => row.externalMessageId)
        .map((row) => [row.externalMessageId as string, row.id]),
    );

    return {
      ...mapConv({ ...c, status: c.status === 'UNREAD' ? 'OPEN' : c.status }),
      participantExtId: c.participantExtId,
      messages: messages.map((m) => {
        const raw = parseRawObject(m.rawPayloadJson);
        const parentFromPayload =
          typeof raw.parentExternalId === 'string'
            ? byExternalId.get(raw.parentExternalId)
            : undefined;
        return {
          id: m.id,
          direction: m.direction,
          senderName: m.senderName,
          senderAvatar: m.senderAvatar,
          senderExternalId: m.senderExternalId,
          content: m.content,
          mediaUrls: m.mediaUrlsJson ? safeJson(m.mediaUrlsJson) : [],
          liked: Boolean(raw.omaLiked),
          parentMessageId: m.parentMessageId ?? parentFromPayload ?? null,
          createdAt: m.createdAt.toISOString(),
        };
      }),
      notes: notes.map((n) => ({
        id: n.id,
        authorUserId: n.authorUserId,
        content: n.content,
        createdAt: n.createdAt.toISOString(),
      })),
    };
  }

  async draftReply(
    tenantId: string,
    actorUserId: string,
    conversationId: string,
    input: {
      language?: string;
      messageId?: string;
      idempotencyKey?: string;
      correlationId?: string;
    },
  ) {
    const conversation = await getPrisma().inboxConversation.findFirst({
      where: tenantWhere(tenantId, { id: conversationId }),
    });
    if (!conversation) {
      throw new DomainError('NOT_FOUND', 'Conversation not found', 404, 'errors.not_found');
    }
    if (!conversation.brandId) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Conversation is not linked to a brand',
        400,
        'errors.validation_failed',
      );
    }
    const messages = await getPrisma().inboxMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      take: 40,
    });
    const sliced = input.messageId
      ? messages.filter(
          (message) =>
            message.createdAt <=
            (messages.find((row) => row.id === input.messageId)?.createdAt ?? new Date()),
        )
      : messages;
    const data = await generateInboxDraft({
      tenantId,
      actorUserId,
      brandId: conversation.brandId,
      conversationId,
      language: input.language,
      channel: conversation.platform,
      messages: sliced.slice(-12).map((message) => ({
        direction: message.direction,
        content: message.content,
        senderName: message.senderName,
      })),
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlationId,
    });
    return { data: { ...data, auto_sent: false } };
  }

  async reply(
    tenantId: string,
    userId: string,
    id: string,
    body: { content?: string; replyToMessageId?: string; mediaUrls?: string[] },
  ) {
    const mediaUrls = sanitizeMediaUrls(body.mediaUrls);
    const content = (body.content ?? '').trim() || (mediaUrls.length ? '📷' : '');
    if (!content) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Reply content required',
        400,
        'errors.validation',
      );
    }
    const c = await getPrisma().inboxConversation.findFirst({
      where: tenantWhere(tenantId, { id }),
    });
    if (!c) throw new DomainError('NOT_FOUND', 'Conversation not found', 404, 'errors.not_found');

    let replyToCommentId: string | null = null;
    let parentMessageId: string | null = null;
    if (body.replyToMessageId) {
      const target = await getPrisma().inboxMessage.findFirst({
        where: { id: body.replyToMessageId, conversationId: id, tenantId },
        select: { id: true, externalMessageId: true },
      });
      if (target) {
        parentMessageId = target.id;
        replyToCommentId = target.externalMessageId ?? null;
      }
    }
    if (c.type !== 'DIRECT_MESSAGE') {
      if (!replyToCommentId) {
        const lastInbound = await getPrisma().inboxMessage.findFirst({
          where: { conversationId: id, direction: 'INBOUND' },
          orderBy: { createdAt: 'desc' },
          select: { externalMessageId: true },
        });
        replyToCommentId = lastInbound?.externalMessageId ?? null;
      }
    }

    const delivery = await tryPlatformReply({
      tenantId,
      platform: c.platform as Platform,
      brandId: c.brandId,
      socialPageId: c.socialPageId,
      externalThreadId: c.externalThreadId,
      type: c.type,
      participantExtId: c.participantExtId,
      replyToCommentId,
      content,
    });

    const msgId = newId();
    const now = new Date();
    await getPrisma().$transaction([
      getPrisma().inboxMessage.create({
        data: {
          id: msgId,
          tenantId,
          conversationId: id,
          externalMessageId: delivery.delivered ? delivery.externalMessageId : null,
          senderExternalId: userId,
          senderName: 'Team',
          content,
          direction: 'OUTBOUND',
          parentMessageId,
          mediaUrlsJson: mediaUrls.length ? JSON.stringify(mediaUrls) : null,
          rawPayloadJson: JSON.stringify({
            platformDelivered: delivery.delivered,
            platformReason: delivery.delivered ? null : delivery.reason,
            ...(parentMessageId ? { replyToMessageId: parentMessageId } : {}),
          }),
        },
      }),
      getPrisma().inboxConversation.update({
        where: { id },
        data: {
          lastMessageAt: now,
          lastMessagePreview: previewOf(content),
          messageCount: { increment: 1 },
          status: c.status === 'CLOSED' ? 'OPEN' : c.status === 'UNREAD' ? 'OPEN' : c.status,
          firstResponseAt: c.firstResponseAt ?? now,
          lastMessageDirection: 'OUTBOUND',
        },
      }),
    ]);

    return {
      id: msgId,
      externalDelivered: delivery.delivered,
      externalMessageId: delivery.delivered ? delivery.externalMessageId : null,
      note: delivery.delivered ? null : delivery.reason,
    };
  }

  async assign(tenantId: string, id: string, body: { assignedToUserId?: string | null }) {
    const c = await getPrisma().inboxConversation.findFirst({
      where: tenantWhere(tenantId, { id }),
    });
    if (!c) throw new DomainError('NOT_FOUND', 'Conversation not found', 404, 'errors.not_found');
    const assignedToUserId =
      body.assignedToUserId === undefined ? c.assignedToUserId : body.assignedToUserId || null;
    const updated = await getPrisma().inboxConversation.update({
      where: { id },
      data: {
        assignedToUserId,
        status: c.status === 'UNREAD' ? 'OPEN' : c.status,
      },
    });
    return { id: updated.id, assignedToUserId: updated.assignedToUserId };
  }

  async setTags(tenantId: string, id: string, body: { tags?: string[] }) {
    const c = await getPrisma().inboxConversation.findFirst({
      where: tenantWhere(tenantId, { id }),
    });
    if (!c) throw new DomainError('NOT_FOUND', 'Conversation not found', 404, 'errors.not_found');
    const tags = (body.tags ?? [])
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 20);
    const updated = await getPrisma().inboxConversation.update({
      where: { id },
      data: { tagsJson: JSON.stringify(tags) },
    });
    return { id: updated.id, tags };
  }

  async setPriority(tenantId: string, id: string, body: { priority?: boolean }) {
    const c = await getPrisma().inboxConversation.findFirst({
      where: tenantWhere(tenantId, { id }),
    });
    if (!c) throw new DomainError('NOT_FOUND', 'Conversation not found', 404, 'errors.not_found');
    const updated = await getPrisma().inboxConversation.update({
      where: { id },
      data: { priority: Boolean(body.priority) },
    });
    return { id: updated.id, priority: updated.priority };
  }

  async addNote(tenantId: string, userId: string, id: string, body: { content?: string }) {
    const content = (body.content ?? '').trim();
    if (!content) {
      throw new DomainError('VALIDATION_FAILED', 'Note content required', 400, 'errors.validation');
    }
    const c = await getPrisma().inboxConversation.findFirst({
      where: tenantWhere(tenantId, { id }),
    });
    if (!c) throw new DomainError('NOT_FOUND', 'Conversation not found', 404, 'errors.not_found');
    const noteId = newId();
    await getPrisma().inboxInternalNote.create({
      data: {
        id: noteId,
        tenantId,
        conversationId: id,
        authorUserId: userId,
        content,
      },
    });
    return { id: noteId, content, authorUserId: userId, createdAt: new Date().toISOString() };
  }

  async updateStatus(tenantId: string, id: string, status: Status) {
    const c = await getPrisma().inboxConversation.findFirst({
      where: tenantWhere(tenantId, { id }),
    });
    if (!c) throw new DomainError('NOT_FOUND', 'Conversation not found', 404, 'errors.not_found');
    const updated = await getPrisma().inboxConversation.update({
      where: { id },
      data: {
        status,
        closedAt: status === 'CLOSED' ? new Date() : null,
        unreadCount: status === 'UNREAD' ? c.unreadCount : status === 'OPEN' ? 0 : c.unreadCount,
      },
    });
    return { id: updated.id, status: updated.status };
  }

  async bulkUpdate(
    tenantId: string,
    body: {
      ids?: string[];
      status?: Status;
      assignedToUserId?: string | null;
      priority?: boolean;
    },
  ) {
    const ids = (body.ids ?? []).filter(Boolean).slice(0, 100);
    if (!ids.length) {
      throw new DomainError('VALIDATION_FAILED', 'ids required', 400, 'errors.validation');
    }
    const data: Record<string, unknown> = {};
    if (body.status) {
      data.status = body.status;
      data.closedAt = body.status === 'CLOSED' ? new Date() : null;
    }
    if (body.assignedToUserId !== undefined) data.assignedToUserId = body.assignedToUserId;
    if (body.priority !== undefined) data.priority = body.priority;
    if (!Object.keys(data).length) {
      throw new DomainError('VALIDATION_FAILED', 'No update fields', 400, 'errors.validation');
    }
    const result = await getPrisma().inboxConversation.updateMany({
      where: tenantWhere(tenantId, { id: { in: ids } }),
      data,
    });
    return { updated: result.count };
  }

  async requestSync(tenantId: string, brandId?: string | null) {
    const queued = await enqueueInboxSync({
      tenantId,
      brandId: brandId ?? null,
      requestedAt: new Date().toISOString(),
    });
    if (!queued) {
      throw new DomainError(
        'CONFLICT_STATE',
        'Inbox sync queue unavailable (Redis). Try again or check worker.',
        503,
        'errors.unavailable',
      );
    }
    return { queued: true };
  }

  async connectionStatus(tenantId: string, brandId?: string | null) {
    const pages = await getPrisma().socialPage.findMany({
      where: {
        tenantId,
        status: 'CONNECTED',
        network: { in: ['FACEBOOK', 'INSTAGRAM'] },
        ...(brandId ? { brandId } : {}),
      },
      select: { id: true, name: true, network: true, metaJson: true, brandId: true },
    });
    const lastSync = pages.reduce<string | null>((acc, p) => {
      try {
        const meta = JSON.parse(p.metaJson || '{}') as { lastInboxSyncAt?: string };
        const t = meta.lastInboxSyncAt;
        if (!t) return acc;
        if (!acc || t > acc) return t;
        return acc;
      } catch {
        return acc;
      }
    }, null);
    return {
      connectedPages: pages.length,
      pages: pages.map((p) => ({
        id: p.id,
        name: p.name,
        network: p.network,
        brandId: p.brandId,
      })),
      lastSyncAt: lastSync,
      realtimeWebhooks: Boolean(process.env.META_APP_SECRET?.trim()),
    };
  }

  async likeMessage(tenantId: string, messageId: string) {
    const msg = await getPrisma().inboxMessage.findFirst({
      where: { id: messageId, tenantId },
    });
    if (!msg) throw new DomainError('NOT_FOUND', 'Message not found', 404, 'errors.not_found');
    const raw = parseRawObject(msg.rawPayloadJson);
    const liked = !raw.omaLiked;
    raw.omaLiked = liked;
    await getPrisma().inboxMessage.update({
      where: { id: messageId },
      data: { rawPayloadJson: JSON.stringify(raw) },
    });
    return { liked };
  }

  async hideMessage(tenantId: string, messageId: string) {
    const msg = await getPrisma().inboxMessage.findFirst({
      where: { id: messageId, tenantId },
      include: { conversation: true },
    });
    if (!msg) throw new DomainError('NOT_FOUND', 'Message not found', 404, 'errors.not_found');
    if (!msg.externalMessageId) {
      throw new DomainError('CONFLICT_STATE', 'Message has no platform id', 409, 'errors.conflict');
    }
    const r = await hidePlatformComment({
      tenantId,
      socialPageId: msg.conversation.socialPageId,
      brandId: msg.conversation.brandId,
      externalCommentId: msg.externalMessageId,
    });
    if (!r.ok) {
      throw new DomainError('CONFLICT_STATE', r.reason ?? 'Hide failed', 502, 'errors.external');
    }
    return { ok: true };
  }

  async deleteMessage(tenantId: string, messageId: string) {
    const msg = await getPrisma().inboxMessage.findFirst({
      where: { id: messageId, tenantId },
      include: { conversation: true },
    });
    if (!msg) throw new DomainError('NOT_FOUND', 'Message not found', 404, 'errors.not_found');
    if (!msg.externalMessageId) {
      throw new DomainError('CONFLICT_STATE', 'Message has no platform id', 409, 'errors.conflict');
    }
    const r = await deletePlatformComment({
      tenantId,
      socialPageId: msg.conversation.socialPageId,
      brandId: msg.conversation.brandId,
      externalCommentId: msg.externalMessageId,
    });
    if (!r.ok) {
      throw new DomainError('CONFLICT_STATE', r.reason ?? 'Delete failed', 502, 'errors.external');
    }
    await getPrisma().inboxMessage.delete({ where: { id: messageId } });
    return { ok: true };
  }

  /** Upsert used by webhook worker after parsing platform payloads. */
  async ingestInbound(input: {
    tenantId: string;
    brandId?: string | null;
    platform: Platform;
    externalThreadId: string;
    type: ConvType;
    externalMessageId?: string | null;
    senderExternalId: string;
    senderName: string;
    senderAvatar?: string | null;
    content: string;
    mediaUrls?: string[];
    rawPayloadJson?: string | null;
  }) {
    const sentiment = classifySentiment(input.content);
    const prisma = getPrisma();
    const existing = await prisma.inboxConversation.findUnique({
      where: {
        tenantId_platform_externalThreadId: {
          tenantId: input.tenantId,
          platform: input.platform,
          externalThreadId: input.externalThreadId,
        },
      },
    });

    const convId = existing?.id ?? newId();
    const priority = sentiment === 'NEGATIVE';
    if (!existing) {
      await prisma.inboxConversation.create({
        data: {
          id: convId,
          tenantId: input.tenantId,
          brandId: input.brandId ?? null,
          platform: input.platform,
          externalThreadId: input.externalThreadId,
          type: input.type,
          status: 'UNREAD',
          sentiment,
          priority,
          participantName: input.senderName,
          participantAvatar: input.senderAvatar ?? null,
          participantExtId: input.senderExternalId,
          lastMessageAt: new Date(),
          lastMessagePreview: previewOf(input.content),
          messageCount: 0,
          unreadCount: 0,
        },
      });
    }

    if (input.externalMessageId) {
      const dup = await prisma.inboxMessage.findFirst({
        where: { conversationId: convId, externalMessageId: input.externalMessageId },
        select: { id: true },
      });
      if (dup) return { conversationId: convId, messageId: dup.id, duplicate: true };
    }

    const messageId = newId();
    await prisma.$transaction([
      prisma.inboxMessage.create({
        data: {
          id: messageId,
          tenantId: input.tenantId,
          conversationId: convId,
          externalMessageId: input.externalMessageId ?? null,
          senderExternalId: input.senderExternalId,
          senderName: input.senderName,
          senderAvatar: input.senderAvatar ?? null,
          content: input.content,
          mediaUrlsJson: input.mediaUrls?.length ? JSON.stringify(input.mediaUrls) : null,
          direction: 'INBOUND',
          rawPayloadJson: input.rawPayloadJson ?? null,
        },
      }),
      prisma.inboxConversation.update({
        where: { id: convId },
        data: {
          lastMessageAt: new Date(),
          lastMessagePreview: previewOf(input.content),
          messageCount: { increment: 1 },
          unreadCount: { increment: 1 },
          sentiment,
          priority: existing?.priority || priority,
          status: existing?.status === 'CLOSED' ? 'UNREAD' : (existing?.status ?? 'UNREAD'),
          lastMessageDirection: 'INBOUND',
          participantName: input.senderName,
          participantAvatar: input.senderAvatar ?? null,
        },
      }),
    ]);

    return { conversationId: convId, messageId, duplicate: false, sentiment };
  }
}

function safeJson(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function parseRawObject(s: string | null | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(s || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function sanitizeMediaUrls(urls: unknown): string[] {
  if (!Array.isArray(urls)) return [];
  return urls
    .map(String)
    .filter((u) => {
      if (u.startsWith('/api/')) return true;
      try {
        const parsed = new URL(u);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    })
    .slice(0, 8);
}

export const inboxService = new InboxService();
