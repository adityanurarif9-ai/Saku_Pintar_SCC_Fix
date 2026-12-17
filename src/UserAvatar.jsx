import React, { useEffect, useState } from 'react';
import { avatarStyles } from './account-utils';

// The official Saku Pintar logo is the default profile avatar when the user has
// not uploaded a custom photo. It also serves as the fallback whenever a custom
// avatar fails to load, so the brand identity stays consistent everywhere.
export const DEFAULT_AVATAR_LOGO = '/saku-pintar-logo.png';

export default function UserAvatar({ src, style = 'blue', size = 40 }) {
  const [broken, setBroken] = useState(false);
  const [logoBroken, setLogoBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);

  const hasCustom = Boolean(src) && !broken;

  return <span className={`user-avatar avatar-${avatarStyles.includes(style) ? style : 'blue'}`} style={{ width: size, height: size }} aria-hidden="true">
    {hasCustom
      ? <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      : logoBroken
        ? <svg width="58%" height="58%" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="8" r="4" /><path d="M4 21v-2a8 8 0 0 1 16 0v2" /></svg>
        : <img className="avatar-logo" src={DEFAULT_AVATAR_LOGO} alt="" draggable={false} onError={() => setLogoBroken(true)} />}
  </span>;
}
