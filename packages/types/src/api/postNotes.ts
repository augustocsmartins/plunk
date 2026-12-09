/** Notes on a post, with mentions and reactions (TryPost `PostNoteResource`, `PostNoteMentionableResource`). */
export type PostNotePart = {type: 'text'; text: string} | {type: 'mention'; id: string; name: string | null} | {type: 'everyone'};

export interface PostNoteReactionSummary {
  emoji: string;
  count: number;
  users: Array<{id: string; name: string}>;
}

export interface PostNoteDto {
  id: string;
  /** The stored markup: a person is `@[user:{uuid}]`, everyone `@[everyone]`. */
  body: string;
  userId: string | null;
  mentions: Array<{id: string; name: string}>;
  parts: PostNotePart[];
  reactions: PostNoteReactionSummary[];
  createdAt: string;
  updatedAt: string;
  /** Only the id, the name (the e-mail, Plunk members have no other name) and the photo of the author. */
  user: {id: string; name: string; photoUrl: string | null} | null;
}

export interface PostNotesPageDto {
  data: PostNoteDto[];
  nextCursor: string | null;
  /** The note a link pointed at, when it is on this post and now loaded. */
  highlightedNoteId: string | null;
}

/** A person a note may mention: who sees the post, the viewer included. */
export interface PostNoteMentionableDto {
  id: string;
  name: string;
  photoUrl: string | null;
  /** The workspace time zone: the mention card shows their local time. */
  timezone: string;
}
