const { writeSettings } = require('./settingsStorage.cjs');
const settingsSnapshot = require('./settingsSnapshot.cjs');

function persistSettingsSync(file, settings, deleteTopicsByHost) {
  const previous = settingsSnapshot.getSnapshot();
  try {
    writeSettings(file, settings);
  } catch (error) {
    console.warn('Failed to persist settings:', error);
    return { persisted: false, error: error.message };
  }

  const revision = settingsSnapshot.setSnapshot(settings);
  if (Array.isArray(previous?.sshHosts) && Array.isArray(settings.sshHosts)) {
    const remaining = new Set(settings.sshHosts.map((host) => host?.id));
    for (const host of previous.sshHosts) {
      if (!host?.id || remaining.has(host.id)) continue;
      try {
        deleteTopicsByHost(host.id);
      } catch (error) {
        console.warn('Failed to cascade-delete host conversations:', error);
      }
    }
  }
  return { persisted: true, revision };
}

module.exports = { persistSettingsSync };
