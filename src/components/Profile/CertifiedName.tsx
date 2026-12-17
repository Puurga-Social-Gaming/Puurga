import React from 'react';
import CertificationBadges from './CertificationBadges';
import ProfileLink from './ProfileLink';

type CertFields = {
  certificationSlug?: string | null;
  certification_slug?: string | null;
  logoCertified?: boolean;
  logo_certified?: boolean;
};

interface CertifiedNameProps {
  name: React.ReactNode;
  username?: string | null;
  certificationSlug?: string | null;
  logoCertified?: boolean;
  /** Pass a user/profile object — cert fields are read automatically */
  user?: CertFields | null;
  size?: 'sm' | 'md';
  className?: string;
  nameClassName?: string;
  asLink?: boolean;
}

function resolveCert(user?: CertFields | null, slug?: string | null, logo?: boolean) {
  return {
    certificationSlug:
      slug ?? user?.certificationSlug ?? user?.certification_slug ?? null,
    logoCertified: Boolean(
      logo ?? user?.logoCertified ?? user?.logo_certified ?? false
    ),
  };
}

/**
 * Display name + certification badges (check / official logo).
 * Use anywhere a person's name is shown in the social UI.
 */
const CertifiedName: React.FC<CertifiedNameProps> = ({
  name,
  username,
  certificationSlug,
  logoCertified,
  user,
  size = 'sm',
  className = '',
  nameClassName = '',
  asLink = true,
}) => {
  const cert = resolveCert(user, certificationSlug, logoCertified);

  const label = (
    <span className={`inline-flex items-center gap-1 min-w-0 max-w-full ${className}`}>
      <span className={`truncate ${nameClassName}`}>{name}</span>
      <CertificationBadges
        certificationSlug={cert.certificationSlug}
        logoCertified={cert.logoCertified}
        size={size}
      />
    </span>
  );

  if (asLink && username) {
    return (
      <ProfileLink username={username} className="inline-flex min-w-0 max-w-full hover:text-accent">
        {label}
      </ProfileLink>
    );
  }

  return label;
};

export default CertifiedName;
