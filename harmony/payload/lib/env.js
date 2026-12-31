'use strict';
/**
 * Sandbox environment for the in-process DSH runtime.
 *
 * Mirrored by `entry/src/main/ets/common/Constants.ets` (EnvNames) and applied again by
 * `app/DshRuntime.ets`; this module is the single Node-side source of defaults.
 *
 * @param {Record<string, string | undefined>} base inherited environment
 * @param {string} filesDir application sandbox files directory
 * @returns {Record<string, string>} environment passed to the DSH process
 */
function buildEnv(base, filesDir) {
  const env = Object.assign({}, base);
  const slash = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const home = slash(filesDir);
  env.HOME = home;
  env.USERPROFILE = home;
  env.DSH_HOME = `${home}/dsh`;
  env.TMPDIR = `${home}/tmp`;
  env.TMP = `${home}/tmp`;
  env.TEMP = `${home}/tmp`;
  env.XDG_DATA_HOME = `${home}/data`;
  env.XDG_CACHE_HOME = `${home}/cache`;
  env.XDG_CONFIG_HOME = `${home}/config`;
  env.XDG_STATE_HOME = `${home}/state`;
  env.NO_PROXY = env.NO_PROXY || '127.0.0.1,localhost,::1';
  env.no_proxy = env.NO_PROXY;
  // HarmonyOS app sandboxes cannot run bwrap/Landlock; the app sandbox itself is the boundary.
  env.DSH_PERMISSION_MODE = env.DSH_PERMISSION_MODE || 'danger-full-access';
  env.PATH = `/system/bin:${home}/bin${env.PATH ? ':' + env.PATH : ''}`;
  return env;
}

module.exports = { buildEnv };
