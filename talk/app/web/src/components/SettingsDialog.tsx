import { useEffect, useState } from 'react';
import { every, MINUTES } from '../../../../src/session/client/history-types.ts';
import { api, type DeviceSettings } from '../api.ts';
import type { Desktop } from '../desktop.ts';
import { LABELS, SYSTEM_LABELS } from '../desktop-labels.ts';
import { Dialog, Dropdown, failure } from './ui.tsx';

export function SettingsDialog({ desktop, onClose }: { desktop: Desktop; onClose: () => void }) {
  const [settings, setSettings] = useState<DeviceSettings | null>(null);
  const [name, setName] = useState('');
  const [login, setLogin] = useState<boolean | null>(null);
  const [error, setError] = useState('');

  const show = (saved: DeviceSettings) => {
    setSettings(saved);
    setName(saved.name);
  };
  const attempt = async (run: () => Promise<void>, failed: string) => {
    setError('');
    try {
      await run();
    } catch (err) {
      setError(failure(err, failed));
    }
  };

  useEffect(() => {
    void attempt(async () => show(await api.deviceSettings()), 'The settings could not be loaded');
    void attempt(async () => setLogin(await desktop.openAtLogin()), 'The settings could not be loaded');
  }, []);

  const save = (change: Partial<DeviceSettings>) => attempt(async () => show(await api.changeDeviceSettings(change)), 'The setting could not be saved');
  const saveName = async () => {
    if (settings && name !== settings.name) await save({ name });
  };
  const choose = async () => {
    const folder = settings && (await desktop.chooseFolder(settings.location));
    if (folder) await save({ location: folder });
  };

  return (
    <Dialog
      title={SYSTEM_LABELS.settingsWindow}
      onClose={() => {
        void saveName();
        onClose();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void saveName();
      }}
    >
      <div className="stack">
        <span id="device-location">{LABELS.location}</span>
        <div className="row">
          <span id="device-location-path" className="field path">
            <bdi>{settings?.location}</bdi>
          </span>
          <button
            type="button"
            className="btn"
            aria-describedby="device-location device-location-path"
            disabled={!settings}
            onClick={() => void attempt(choose, 'The setting could not be saved')}
          >
            {desktop.platform === 'darwin' ? LABELS.choose : LABELS.browse}
          </button>
        </div>
      </div>
      <div className="stack">
        <label htmlFor="device-name">{LABELS.name}</label>
        <input id="device-name" className="field" value={name} disabled={!settings} spellCheck={false} onChange={(e) => setName(e.target.value)} onBlur={() => void saveName()} />
      </div>
      <div className="stack" role="group" aria-labelledby="device-backup">
        <span id="device-backup">{LABELS.autoBackup}</span>
        <Dropdown
          label={LABELS.autoBackup}
          className="boxed"
          items={MINUTES.map((n) => ({
            label: every(n),
            checked: n === settings?.autoBackupMinutes,
            disabled: !settings,
            onSelect: () => save({ autoBackupMinutes: n }),
          }))}
        >
          <span>{settings && every(settings.autoBackupMinutes)}</span>
        </Dropdown>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={login ?? false}
          disabled={login === null}
          onChange={(e) => {
            const on = e.target.checked;
            void attempt(async () => setLogin(await desktop.setOpenAtLogin(on)), 'The setting could not be saved');
          }}
        />
        {LABELS.openAtLogin}
      </label>
      <div className="end">
        <p className="error logo-error" role="alert">
          {error}
        </p>
        <button
          type="button"
          className="btn"
          onClick={() => {
            void saveName();
            onClose();
          }}
        >
          Done
        </button>
      </div>
    </Dialog>
  );
}
