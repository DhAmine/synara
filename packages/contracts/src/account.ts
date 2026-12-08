import { Schema } from "effect";

import {
  boundedTrimmedNonEmptyString,
  EnvironmentId,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "./baseSchemas";

/** Human-entered names: display name, workspace name, host name. */
export const ACCOUNT_NAME_MAX_LENGTH = 200;
/** A host endpoint URL. Real endpoint origins are tens of characters. */
export const ACCOUNT_ENDPOINT_URL_MAX_LENGTH = 2048;
/** A semver-ish app version string. */
export const ACCOUNT_APP_VERSION_MAX_LENGTH = 64;
/** Opaque provider-issued tokens/ids the client echoes back on auth routes. */
export const ACCOUNT_AUTH_TOKEN_MAX_LENGTH = 4096;

export const AccountHostTransport = Schema.Literals(["lan", "tailscale", "cloudflare"]);
export type AccountHostTransport = typeof AccountHostTransport.Type;

export const AccountHostEndpoint = Schema.Struct({
  url: boundedTrimmedNonEmptyString(ACCOUNT_ENDPOINT_URL_MAX_LENGTH),
  transport: AccountHostTransport,
});
export type AccountHostEndpoint = typeof AccountHostEndpoint.Type;

export const AccountHostPlatform = Schema.Literals(["darwin", "linux", "windows"]);
export type AccountHostPlatform = typeof AccountHostPlatform.Type;

export const AccountHostKind = Schema.Literals(["local", "ssh-managed"]);
export type AccountHostKind = typeof AccountHostKind.Type;

/**
 * A WorkOS organization as this API surfaces it. Organizations are the unit of
 * host ownership: every user has at least a personal one, and a team is the
 * same thing with more members.
 */
export const OrganizationSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
});
export type OrganizationSummary = typeof OrganizationSummary.Type;

export const AccountHost = Schema.Struct({
  id: TrimmedNonEmptyString,
  environmentId: EnvironmentId,
  name: TrimmedNonEmptyString,
  platform: AccountHostPlatform,
  kind: AccountHostKind,
  endpoints: Schema.Array(AccountHostEndpoint),
  appVersion: Schema.optional(TrimmedNonEmptyString),
  /** Authorization owner. */
  ownerUserId: TrimmedNonEmptyString,
  /** Whether non-owner members of the owning organization may see and use it. */
  discoverable: Schema.Boolean,
  /** Whether a host public key is currently linked. */
  linked: Schema.Boolean,
  /** Monotonic key epoch; host proofs bind to this value. */
  keyGeneration: NonNegativeInt,
  /** Set by list reads to distinguish an owner row from an org-visible row. */
  mine: Schema.optional(Schema.Boolean),
  createdAt: TrimmedNonEmptyString,
  lastSeenAt: TrimmedNonEmptyString,
});
export type AccountHost = typeof AccountHost.Type;

/**
 * The handle a profile is known by. Lowercase so it reads the same everywhere
 * it is shown and compares the same everywhere it is stored, and bounded at
 * both ends by the pattern: it must start on an alphanumeric and may not end
 * on a hyphen, which is what keeps `-`, `a-`, and `--` out.
 */
export const AccountProfileHandle = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/),
);
export type AccountProfileHandle = typeof AccountProfileHandle.Type;

/**
 * An avatar accent, as the web app's `PROFILE_AVATAR_COLORS` palette writes
 * them. Checked as a hex triplet rather than against the palette itself: the
 * palette is a web-side design decision that will change without a deploy of
 * the account service, and a server that rejected tomorrow's swatch would be
 * the thing standing between a user and their own profile.
 */
export const AccountProfileAvatarColor = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/));
export type AccountProfileAvatarColor = typeof AccountProfileAvatarColor.Type;

/** The owner's selected theme accent for each public-profile appearance. */
export const AccountProfileThemeAccent = Schema.Struct({
  light: AccountProfileAvatarColor,
  dark: AccountProfileAvatarColor,
});
export type AccountProfileThemeAccent = typeof AccountProfileThemeAccent.Type;

/**
 * Published social usernames (never URLs; the page builds each canonical link). The
 * patterns mirror packages/shared/src/socialLinks.ts, which also normalizes pasted URLs.
 * On update an object replaces the whole set, so an omitted or null platform is removed.
 */
export const AccountProfileSocialLinks = Schema.Struct({
  x: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]{1,15}$/)))),
  linkedin: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]{2,99}$/))),
  ),
  github: Schema.optional(
    Schema.NullOr(
      Schema.String.check(Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/)),
    ),
  ),
  threads: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._]{1,30}$/))),
  ),
  youtube: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{3,30}$/))),
  ),
});
export type AccountProfileSocialLinks = typeof AccountProfileSocialLinks.Type;

/**
 * Where a profile's avatar image comes from:
 *
 *   sso         — mirror the identity provider's picture (the default).
 *   uploaded    — serve the image the owner uploaded via PUT /profile/avatar.
 *   placeholder — no image at all; clients render initials on `avatarColor`.
 */
export const AccountProfileAvatarSource = Schema.Literals(["sso", "uploaded", "placeholder"]);
export type AccountProfileAvatarSource = typeof AccountProfileAvatarSource.Type;

/**
 * The part of a user's identity Synara owns, as opposed to what WorkOS knows.
 * Its existence is what "onboarding is finished" means — there is no separate
 * flag, so a profile row and a completed onboarding are the same fact.
 */
export const AccountProfile = Schema.Struct({
  handle: AccountProfileHandle,
  displayName: TrimmedNonEmptyString,
  avatarColor: AccountProfileAvatarColor,
  /**
   * The owner's light/dark theme accents, or null when not published.
   * Optional for wire compat with pre-accent servers; absent means null.
   */
  themeAccent: Schema.optional(Schema.NullOr(AccountProfileThemeAccent)),
  /** Custom public-profile accent. Null follows theme; omission preserves it on PUT. */
  accentColor: Schema.optional(Schema.NullOr(AccountProfileAvatarColor)),
  /** The owner's published social usernames; absent (older servers) means none. */
  socialLinks: Schema.optional(Schema.NullOr(AccountProfileSocialLinks)),
  /**
   * Whether the profile is served publicly at trysynara.com/@handle.
   * Optional-with-default rather than required so a client built before
   * visibility existed still decodes a server's answer; absent means
   * private, which is also the default for every new profile.
   */
  public: Schema.optional(Schema.Boolean),
  /**
   * The resolved avatar image URL — an uploaded object's public URL, the
   * identity provider's picture, or null for a placeholder (and for an sso
   * source when the provider has no picture). Optional for wire compat with
   * pre-avatar servers; absent reads the same as null.
   */
  avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
  /** Where the avatar comes from. Optional for wire compat; absent means "sso". */
  avatarSource: Schema.optional(AccountProfileAvatarSource),
});
export type AccountProfile = typeof AccountProfile.Type;

export const AccountMe = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  email: TrimmedNonEmptyString,
  image: Schema.optional(TrimmedNonEmptyString),
  /** The organization the caller's token is scoped to; hosts belong to it. */
  organization: OrganizationSummary,
  /**
   * The caller's Synara profile, or `null` when they have not onboarded.
   * Optional rather than required so a client built before profiles existed
   * still decodes a response from a server that sends them.
   */
  profile: Schema.optional(Schema.NullOr(AccountProfile)),
  /** Current public-page availability, including entitlement; absent hides public links. */
  publicProfileAvailable: Schema.optional(Schema.Boolean),
});
export type AccountMe = typeof AccountMe.Type;

/**
 * Whether this machine currently has a usable account session, and who it
 * belongs to. Deliberately not a boolean plus a nullable user: a signed-in
 * state without an identity is not representable.
 */
export const AccountStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("signed-out") }),
  Schema.Struct({
    state: Schema.Literal("signed-in"),
    me: AccountMe,
    accountAuthority: Schema.optional(TrimmedNonEmptyString),
  }),
]);
export type AccountStatus = typeof AccountStatus.Type;
