import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, type RemotePairingDevice, type RemoteTrustScope } from "@synara/contracts";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";

import { describe, expect, it } from "vitest";
import { ServerConfig } from "../../config";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite";
import { RemoteDeviceTrustRepositoryLive } from "../../persistence/Layers/RemoteDeviceTrust";
import { RemoteDeviceTrustRepository } from "../../persistence/Services/RemoteDeviceTrust";
import * as NodeSqliteClient from "../../persistence/NodeSqliteClient";
import { runMigrations } from "../../persistence/Migrations";
import { AuthControlPlane } from "../Services/AuthControlPlane";
import { BootstrapCredentialService } from "../Services/BootstrapCredentialService";
import { AuthControlPlaneLive, AuthCoreLive } from "./AuthControlPlane";
import { ServerSecretStoreLive } from "./ServerSecretStore";

const scope: RemoteTrustScope = {
  environmentId: EnvironmentId.makeUnsafe("source-installation"),
  rootFingerprint: "a".repeat(64),
  accountAuthority: "https://accounts.example.test",
  userId: "owner",
  organizationId: "personal-org",
};

function layers(database = SqlitePersistenceMemory) {
  return Layer.mergeAll(
    AuthControlPlaneLive.pipe(Layer.provideMerge(AuthCoreLive)),
    RemoteDeviceTrustRepositoryLive,
  ).pipe(
    Layer.provideMerge(database),
    Layer.provide(ServerSecretStoreLive),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "synara-remote-trust-" })),
    Layer.provide(NodeServices.layer),
  );
}

async function device(): Promise<RemotePairingDevice> {
  const keys = await generateKeyPair("ES256", { extractable: true });
  const publicKey = await exportJWK(keys.publicKey);
  return {
    deviceJkt: await calculateJwkThumbprint(publicKey),
    publicKey: publicKey as RemotePairingDevice["publicKey"],
    label: "Client laptop",
  };
}

describe("remote pairing through the durable auth control plane", () => {
  it("leaves publication headroom when the account API clock is 30 seconds behind", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const control = yield* AuthControlPlane;
        const apiNow = Date.now() - 30_000;
        const invite = yield* control.remotePairing.create(scope);
        // The account API rejects any expiry more than ten minutes ahead of its clock.
        expect(Date.parse(invite.expiresAt)).toBeLessThanOrEqual(apiNow + 600_000);
        expect(Date.parse(invite.expiresAt)).toBeGreaterThan(Date.now());
        const verified = yield* control.remotePairing.verifyInvitation(
          scope,
          invite.inviteId,
          invite.secret,
        );
        expect(verified.expiresAt).toBe(invite.expiresAt);
      }).pipe(Effect.provide(layers())),
    );
  });

  it("an explicit identity reset revokes old devices and even unused invitations", async () => {
    const peer = await device();
    await Effect.runPromise(
      Effect.gen(function* () {
        const control = yield* AuthControlPlane;
        const trust = yield* RemoteDeviceTrustRepository;
        const invite = yield* control.remotePairing.create(scope);
        const unused = yield* control.remotePairing.create(scope);
        yield* control.remotePairing.requestApproval(scope, invite.inviteId, peer);
        expect(yield* control.remotePairing.approve(scope, invite.inviteId, peer.deviceJkt)).toBe(
          true,
        );
        yield* trust.resetEnvironment(scope.environmentId, new Date().toISOString());
        expect(yield* trust.authorize(scope, peer.deviceJkt)).toBeUndefined();
        expect(yield* control.remotePairing.approve(scope, invite.inviteId, peer.deviceJkt)).toBe(
          false,
        );
        expect(
          (yield* Effect.result(
            control.remotePairing.verifyInvitation(scope, unused.inviteId, unused.secret),
          ))._tag,
        ).toBe("Failure");
      }).pipe(Effect.provide(layers())),
    );
  });

  it("isolates the bootstrap purpose, requires exact-device approval and commits idempotently", async () => {
    const peer = await device();
    await Effect.runPromise(
      Effect.gen(function* () {
        const control = yield* AuthControlPlane;
        const bootstrap = yield* BootstrapCredentialService;
        const trust = yield* RemoteDeviceTrustRepository;
        const sql = yield* SqlClient.SqlClient;
        const invite = yield* control.remotePairing.create(scope);
        const stored = yield* sql<{
          credential: string;
        }>`SELECT credential FROM auth_pairing_links WHERE id = ${invite.inviteId}`;
        expect(stored[0]!.credential).not.toContain(invite.secret);
        expect(stored[0]!.credential).toMatch(/^[a-f0-9]{64}$/);
        expect(yield* bootstrap.listActive()).toEqual([]);
        for (const token of [invite.secret, stored[0]!.credential]) {
          expect((yield* Effect.result(bootstrap.consume(token)))._tag).toBe("Failure");
        }
        expect(yield* trust.authorize(scope, peer.deviceJkt)).toBeUndefined();
        yield* control.remotePairing.verifyInvitation(scope, invite.inviteId, invite.secret);
        expect(yield* control.remotePairing.requestApproval(scope, invite.inviteId, peer)).toBe(
          true,
        );
        expect(yield* control.remotePairing.approve(scope, invite.inviteId, "another-device")).toBe(
          false,
        );
        expect(yield* trust.authorize(scope, peer.deviceJkt)).toBeUndefined();
        expect(yield* control.remotePairing.approve(scope, invite.inviteId, peer.deviceJkt)).toBe(
          true,
        );
        const accepted = yield* trust.authorize(scope, peer.deviceJkt);
        expect(accepted?.generation).toBe(1);
        // A response lost after commit cannot enroll a second key or increment generation.
        expect(yield* control.remotePairing.approve(scope, invite.inviteId, peer.deviceJkt)).toBe(
          true,
        );
        expect((yield* trust.authorize(scope, peer.deviceJkt))?.generation).toBe(1);
        expect(
          yield* control.remotePairing.requestApproval(scope, invite.inviteId, {
            ...peer,
            deviceJkt: "new-key",
          }),
        ).toBe(false);
        const listed = yield* control.remotePairing.list(scope);
        expect(JSON.stringify(listed)).not.toContain(invite.secret);
        expect(JSON.stringify(listed)).not.toContain(stored[0]!.credential);
        expect(
          (yield* Effect.result(
            control.remotePairing.verifyInvitation(scope, invite.inviteId, "x".repeat(43)),
          ))._tag,
        ).toBe("Failure");
      }).pipe(Effect.provide(layers()), Effect.scoped),
    );
  });

  it("refuses expired, cancelled and imported invitations and trust", async () => {
    const peer = await device();
    await Effect.runPromise(
      Effect.gen(function* () {
        const control = yield* AuthControlPlane;
        const trust = yield* RemoteDeviceTrustRepository;
        const sql = yield* SqlClient.SqlClient;
        const expired = yield* control.remotePairing.create(scope);
        yield* sql`UPDATE auth_pairing_links SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ${expired.inviteId}`;
        expect(
          (yield* Effect.result(
            control.remotePairing.verifyInvitation(scope, expired.inviteId, expired.secret),
          ))._tag,
        ).toBe("Failure");
        expect(yield* control.remotePairing.requestApproval(scope, expired.inviteId, peer)).toBe(
          false,
        );
        const cancelled = yield* control.remotePairing.create(scope);
        yield* control.remotePairing.revoke(scope, cancelled.inviteId);
        expect(
          (yield* Effect.result(
            control.remotePairing.verifyInvitation(scope, cancelled.inviteId, cancelled.secret),
          ))._tag,
        ).toBe("Failure");
        const invite = yield* control.remotePairing.create(scope);
        yield* control.remotePairing.requestApproval(scope, invite.inviteId, peer);
        yield* control.remotePairing.approve(scope, invite.inviteId, peer.deviceJkt);
        for (const imported of [
          { ...scope, environmentId: EnvironmentId.makeUnsafe("beta-destination") },
          { ...scope, rootFingerprint: "b".repeat(64) },
          { ...scope, userId: "different-owner" },
        ]) {
          expect(yield* trust.authorize(imported, peer.deviceJkt)).toBeUndefined();
          expect(
            (yield* Effect.result(
              control.remotePairing.verifyInvitation(imported, invite.inviteId, invite.secret),
            ))._tag,
          ).toBe("Failure");
        }
      }).pipe(Effect.provide(layers()), Effect.scoped),
    );
  });

  it("keeps a revocation tombstone after database reopen and invalidates old generations after re-pair", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "synara-trust-restart-"));
    const peer = await device();
    const database = () =>
      Layer.effectDiscard(runMigrations()).pipe(
        Layer.provideMerge(
          NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") }),
        ),
      );
    let inviteId = "";
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const control = yield* AuthControlPlane;
          const trust = yield* RemoteDeviceTrustRepository;
          const invite = yield* control.remotePairing.create(scope);
          inviteId = invite.inviteId;
          yield* control.remotePairing.requestApproval(scope, inviteId, peer);
          yield* control.remotePairing.approve(scope, inviteId, peer.deviceJkt);
          let notified = false;
          const unsubscribe = trust.onRevoked(() => {
            notified = true;
          });
          yield* trust.revoke(scope, peer.deviceJkt, new Date().toISOString());
          expect(notified).toBe(true);
          unsubscribe();
        }).pipe(Effect.provide(layers(database())), Effect.scoped),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const control = yield* AuthControlPlane;
          const trust = yield* RemoteDeviceTrustRepository;
          expect(yield* trust.authorize(scope, peer.deviceJkt)).toBeUndefined();
          expect(yield* trust.authorize(scope, "cloud-new-key")).toBeUndefined();
          expect(yield* control.remotePairing.approve(scope, inviteId, peer.deviceJkt)).toBe(false);
          expect((yield* trust.list(scope))[0]?.revokedAt).not.toBeNull();
          const fresh = yield* control.remotePairing.create(scope);
          yield* control.remotePairing.requestApproval(scope, fresh.inviteId, peer);
          yield* control.remotePairing.approve(scope, fresh.inviteId, peer.deviceJkt);
          expect(yield* trust.authorize(scope, peer.deviceJkt, 1)).toBeUndefined();
          expect((yield* trust.authorize(scope, peer.deviceJkt))?.generation).toBe(3);
        }).pipe(Effect.provide(layers(database())), Effect.scoped),
      );
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
  it("pauses connections without forgetting devices and keeps the switch across approvals", async () => {
    const peer = await device();
    const other = await device();
    await Effect.runPromise(
      Effect.gen(function* () {
        const control = yield* AuthControlPlane;
        const trust = yield* RemoteDeviceTrustRepository;
        const invite = yield* control.remotePairing.create(scope);
        yield* control.remotePairing.requestApproval(scope, invite.inviteId, peer);
        yield* control.remotePairing.approve(scope, invite.inviteId, peer.deviceJkt);
        expect(yield* trust.allowsConnections(scope)).toBe(true);
        const closed: Array<string | undefined> = [];
        const unsubscribe = trust.onRevoked((_scope, jkt) => closed.push(jkt));
        yield* trust.setAllowConnections(scope, false);
        unsubscribe();
        expect(closed).toEqual([peer.deviceJkt]);
        expect(yield* trust.allowsConnections(scope)).toBe(false);
        expect(yield* trust.authorize(scope, peer.deviceJkt)).toBeUndefined();
        // A later approval must not silently turn the owner's switch back on.
        const second = yield* control.remotePairing.create(scope);
        yield* control.remotePairing.requestApproval(scope, second.inviteId, other);
        yield* control.remotePairing.approve(scope, second.inviteId, other.deviceJkt);
        expect(yield* trust.authorize(scope, other.deviceJkt)).toBeUndefined();
        const devices = yield* trust.list(scope);
        expect(devices.map((entry) => [entry.revokedAt, entry.enrolledVia])).toEqual([
          [null, "approval"],
          [null, "approval"],
        ]);
        yield* trust.setAllowConnections(scope, true);
        expect((yield* trust.authorize(scope, peer.deviceJkt))?.generation).toBe(1);
        yield* trust.markConnected(scope, peer.deviceJkt, "2026-10-06T12:00:00.000Z");
        expect(
          (yield* trust.list(scope)).find((entry) => entry.deviceJkt === peer.deviceJkt)
            ?.lastConnectedAt,
        ).toBe("2026-10-06T12:00:00.000Z");
      }).pipe(Effect.provide(layers()), Effect.scoped),
    );
  });
});
