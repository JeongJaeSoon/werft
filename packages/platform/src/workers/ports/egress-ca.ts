import type { Principal } from "../../access-control/index.ts";

/** One authority's public part; a private key is in no record. */
export type EgressCaRecord = {
  id: string;
  state: "current" | "next" | "retired";
  /** The certificate's DER. */
  certificate: Uint8Array;
  /** SHA-256 of `certificate`, lower case hex. */
  fingerprint: string;
  createdAt: Date;
  notAfter: Date;
  /** Retired only: when new sessions stop trusting it. */
  trustedUntil: Date | null;
};

export type EgressCaView = {
  /** `current`, then `next`, then the retired, the latest first. */
  records: EgressCaRecord[];
  /** `next` waits on an open run whose claim did not hand it. */
  waiting: boolean;
};

export type EgressCaStore = {
  /**
   * What there is. Makes no authority; a rotation that is due is moved on
   * first, as `trusted` moves it.
   */
  read(): Promise<EgressCaView>;
  /**
   * What a session starting now trusts. Makes the first authority when there
   * is none, puts `next` in place once no open run was handed authorities
   * without it, and
   * drops the retired whose trust has ended.
   */
  trusted(): Promise<EgressCaRecord[]>;
  /**
   * A leaf for `host` over `subjectSpki`, signed by the current authority
   * after the same making and moving on `trusted` does.
   */
  signLeaf(input: {
    host: string;
    subjectSpki: Uint8Array;
  }): Promise<{ certificate: Uint8Array; notAfter: Date }>;
  /**
   * `staged` makes `next`; `now` puts a new authority (`next`, when one
   * waits) in place at once. With none yet, either makes the first. The
   * person's role is read again under lock, and the receipt commits with it.
   */
  rotate(input: {
    principal: Principal;
    actorUserId: string;
    workspaceId: string;
    mode: "staged" | "now";
  }): Promise<
    | { outcome: "rotated"; view: EgressCaView; receiptId: string }
    | { outcome: "actor_inactive" | "rotation_pending" }
  >;
};
