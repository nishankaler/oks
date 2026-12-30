// Saved shape and expression IDs stay stable when an agent moves between views.
type Portrait = { shape: string; expression: string; color: string; flat?: boolean }

// The sidebar uses just the silhouette and eyes of each full portrait.
const shells: Record<string, string> = {
  cercle: 'M22 12V8a4 4 0 1 1 4 0v4Q43 13 43 28T24 45 5 28Q5 13 22 12Z',
  squircle: 'M6 24 5 9Q5 4 10 7L18 12H30L38 7Q43 4 43 9L42 24Q46 45 24 45T6 24Z',
  triangle: 'M4 29 18 7Q24-1 30 7L44 29Q49 42 36 43H12Q-1 42 4 29Z',
  hexagone: 'M3 22Q3 17 8 14L19 7Q24 4 29 7L40 14Q45 17 45 22V31Q45 36 40 39L30 44Q24 47 18 44L8 39Q3 36 3 31Z',
  carre: 'M8 20V14Q8 9 13 9H35Q40 9 40 14V20H43Q47 20 47 24V31Q47 35 43 35H40V37Q40 43 34 43H14Q8 43 8 37V35H5Q1 35 1 31V24Q1 20 5 20Z',
  galet: 'M4 31Q4 17 19 12L34 5Q39 3 38 9L36 15Q45 22 44 32Q43 44 24 44T4 31Z',
  pentagone: 'M6 18 19 5Q24 0 29 5L42 18Q46 22 44 29L40 39Q38 44 32 44H16Q10 44 8 39L4 29Q2 22 6 18Z',
  capsule: 'M12 15H17V10Q17 6 21 6H27Q31 6 31 10V15H36Q47 15 47 28T36 41H12Q1 41 1 28T12 15Z',
  losange: 'M4 20 18 6Q24 0 30 6L44 20Q50 26 44 32L30 44Q24 49 18 44L4 32Q-2 26 4 20Z',
  nuage: 'M3 23Q0 11 13 13Q14 5 24 5T35 13Q48 11 45 23Q51 32 41 37Q39 46 30 43Q24 49 18 43Q9 46 7 37Q-3 32 3 23Z',
  fantome: 'M5 26Q5 5 24 5T43 26V42Q43 47 38 44L33 41 27 45Q24 47 21 45L15 41 10 44Q5 47 5 42Z',
  meduse: 'M3 27Q3 6 24 6T45 27Q45 34 38 35V40Q38 47 32 44L30 36H27V43Q24 49 21 43V36H18L16 44Q10 47 10 40V35Q3 34 3 27Z',
  poulpe: 'M7 24Q5 10 16 10L13 6Q13 2 18 4L24 9 30 4Q35 2 35 6L32 10Q43 10 41 24L46 36Q48 43 41 42L36 37Q33 48 24 42Q15 48 12 37L7 42Q0 43 2 36Z',
}

const faces: Record<string, string> = {
  attentif: 'M18 24v5m12-5v5',
  curieux: 'M18 26v2m12-5v5',
  neutre: 'M18 26v1m12-1v1',
  surpris: 'M18 26a1.7 1.7 0 1 1 0 .1M30 26a1.7 1.7 0 1 1 0 .1',
  excite: 'M15 24l5 3-5 3m18-6-5 3 5 3',
  heureux: 'M15 28q3-6 6 0m6 0q3-6 6 0',
  hilare: 'M15 27q3-6 6 0m6 0q3-6 6 0M22 30q2 3 4 0',
  colere: 'M15 24l5 3v2m13-5-5 3v2',
  triste: 'M15 27l5-3m8 0 5 3m-11 4q2-3 4 0',
  effraye: 'M18 23v3m12-3v3m-10 5 2-2 2 2 2-2 2 2',
  mefiant: 'M15 26l5 1m8 0 5-1',
  confus: 'M15 27l5-2m8 0 5 2',
  fier: 'M15 25q3 5 6 0m6 0q3 5 6 0',
  timide: 'M18 26v1m12-1v1m-8 3q2 2 4 0',
  blase: 'M15 26h5m8 0h5',
  somnolent: 'M15 27q3 2 6 0m6 0q3 2 6 0',
}

export function agentPaths(portrait: Portrait) {
  return {
    shell: Object.hasOwn(shells, portrait.shape) ? shells[portrait.shape] : shells.cercle,
    eyes: Object.hasOwn(faces, portrait.expression) ? faces[portrait.expression] : faces.attentif,
  }
}

export function agentArt(portrait: Portrait) {
  const color = /^#[0-9a-f]{6}$/i.test(portrait.color) ? portrait.color : '#5185ef'
  const paths = agentPaths(portrait)
  const flat = portrait.flat
  return `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
    <defs>
      <linearGradient id="case" x2="0.2" y2="1">
        <stop stop-color="white" stop-opacity=".62"/>
        <stop offset=".45" stop-color="white" stop-opacity=".08"/>
        <stop offset=".78" stop-opacity="0"/>
        <stop offset="1" stop-color="#241447" stop-opacity=".36"/>
      </linearGradient>
    </defs>
    <path d="${paths.shell}" fill="${color}"/>
    ${flat ? '' : `<path d="${paths.shell}" fill="url(#case)" stroke="white" stroke-width=".85" stroke-opacity=".35"/>`}
    <rect x="9" y="18" width="30" height="17" rx="${flat ? 5 : 8.5}" fill="#121324" stroke="#fff" stroke-opacity=".34"/>
    ${flat ? '' : '<path d="M11 26Q12 19 19 19H30Q35 19 37 23Q22 21 11 26" fill="#fff" opacity=".15"/>'}
    <path d="${paths.eyes}" stroke="#fff" stroke-width="${portrait.expression === 'surpris' ? 2.2 : 3}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </svg>`
}

export function agentIcon(portrait: Portrait) {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(agentArt(portrait))
}
