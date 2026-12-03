/** The type of an Update. */
export type Kind = 'post' | 'claim' | 'resolve' | 'assign';

/** Fields shared by every Update. */
export interface BaseUpdate {
  /** Sequence_Number: positive integer, server-assigned. */
  seq: number;
  kind: Kind;
  /** Handle as stored (trimmed, whitespace-collapsed, original case). */
  author: string;
  /** ISO 8601 UTC timestamp. */
  at: string;
}

export interface PostUpdate extends BaseUpdate {
  kind: 'post';
  /** 1-500 code points after trim. */
  text: string;
  task: boolean;
}

export interface ClaimUpdate extends BaseUpdate {
  kind: 'claim';
  /** Task_Id: the seq of the Post_Update being claimed. */
  target: number;
}

export interface ResolveUpdate extends BaseUpdate {
  kind: 'resolve';
  /** Task_Id: the seq of the Post_Update being resolved. */
  target: number;
  /** Closing_Note: 1-280 code points after trim. */
  note: string;
}

export interface AssignUpdate extends BaseUpdate {
  kind: 'assign';
  /** Task_Id: the seq of the Post_Update being assigned. */
  target: number;
  /** Assignee handle as stored (trimmed, whitespace-collapsed, original case). */
  assignee: string;
}

export type Update = PostUpdate | ClaimUpdate | ResolveUpdate | AssignUpdate;

/** Outcome of an accepted or rejected action (post, claim or resolve). */
export type ActionResult<TUpdate extends Update = Update> =
  | { ok: true; update: TUpdate }
  | { ok: false; error: string };

/** Outcome of a field validator. `error` names the violated rule. */
export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };
