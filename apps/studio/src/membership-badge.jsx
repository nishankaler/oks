import React, { useId } from 'react'

// Twelve sharp points with a shallow inset keep the silhouette legible at text size.
const seal =
  '16,0.8 19.3,3.7 23.6,2.8 25,7 29.2,8.4 28.3,12.7 31.2,16 28.3,19.3 29.2,23.6 25,25 23.6,29.2 19.3,28.3 16,31.2 12.7,28.3 8.4,29.2 7,25 2.8,23.6 3.7,19.3 0.8,16 3.7,12.7 2.8,8.4 7,7 8.4,2.8 12.7,3.7'
const blue = '#1d9bf0'
const check = 'm10 16.2 4.1 4.1 8.1-8.4'

export function MembershipBadge({ tier, size = 19 }) {
  const id = useId()
  if (!['lite', 'pro', 'max', 'ultra', 'enterprise'].includes(tier)) return null
  const gold = tier === 'max' || tier === 'ultra' || tier === 'enterprise'
  const label = tier[0].toUpperCase() + tier.slice(1) + ' member'
  return (
    <svg
      className="membership-badge"
      role="img"
      aria-label={label}
      viewBox="0 0 32 32"
      width={size}
      height={size}
    >
      <title>{label}</title>
      {gold && (
        <defs>
          <linearGradient id={id} x1=".18" y1="0" x2=".82" y2="1">
            <stop stopColor="#ffb400" />
            <stop offset=".18" stopColor="#ffdc24" />
            <stop offset=".28" stopColor="#fffec9" />
            <stop offset=".36" stopColor="#ffe74a" />
            <stop offset=".54" stopColor="#ffb000" />
            <stop offset=".68" stopColor="#ffca08" />
            <stop offset=".8" stopColor="#fff999" />
            <stop offset=".9" stopColor="#ffdc24" />
            <stop offset="1" stopColor="#ffb400" />
          </linearGradient>
        </defs>
      )}
      <polygon
        points={seal}
        fill={gold ? 'url(#' + id + ')' : blue}
        stroke={gold ? '#ffce17' : blue}
        strokeWidth="1.1"
      />
      {gold && <path d="M10 5.8 11 9l3.2 1-3.2 1-1 3.2L9 11l-3.2-1L9 9Z" fill="white" />}
      <g strokeLinecap="round" strokeLinejoin="round" fill="none">
        {gold && <path d={check} stroke="#e79000" strokeWidth="5.2" />}
        <path d={check} stroke="white" strokeWidth="3.8" />
      </g>
    </svg>
  )
}
