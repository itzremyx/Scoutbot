const MARK_ROLE_IDS = ['1568020506123173960', '1568020415903834132', '1568034634116243456'];

function hasMarkRole(member) {
  return Boolean(member?.roles?.cache?.some((role) => MARK_ROLE_IDS.includes(role.id)));
}

module.exports = { MARK_ROLE_IDS, hasMarkRole };
