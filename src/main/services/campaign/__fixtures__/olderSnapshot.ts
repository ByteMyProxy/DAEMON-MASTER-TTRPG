import fs from 'fs';
import path from 'path';
import type { SnapshotEnvelope } from '../../../../shared/types/session.js';

/** Turns a saved snapshot into one from before #812: only the open session's chat, no fights, no files, no character row. */
export function makeOlder(dataDir: string, dataPath: string, edit: (envelope: SnapshotEnvelope) => void = () => {}): void {
  const file = path.join(dataDir, dataPath);
  const { whole, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8')) as SnapshotEnvelope;
  const messages = (whole?.chat.messages ?? []).filter((m) => m.session_id === rest.session?.id)
    .map(({ id, role, content, metadata_json, feedback_json, created_at }) => ({ id, role, content, metadata_json, feedback_json, created_at }));
  const older = { ...rest, snapshot_version: 6, messages } as unknown as SnapshotEnvelope;
  edit(older);
  fs.writeFileSync(file, JSON.stringify(older));
}
