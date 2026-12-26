export const arrow = '<svg aria-hidden="true" width="23" height="20" viewBox="0 0 24 20" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M1 10H22M14 2L22 10L14 18"/></svg>'
export const mark = '<svg aria-hidden="true" width="39" height="37" viewBox="0 0 39 37" fill="currentColor"><path d="M10 2H39L32 11H3ZM7 14H36L29 23H0ZM10 26H39L32 35H3Z"/></svg>'

/** A coin that goes into a stack of ledgers and comes straight back. */
export function machine() {
  const layer = (y: number) => `<g transform="translate(0 ${y})"><path d="M75 305V338L308 454L541 338V305" fill="#151512"/><path d="M308 454L541 338V305L308 421Z" fill="url(#hatch)"/><path d="M75 305L308 189L541 305L308 421Z" fill="#ffe000"/><path d="M308 421V454"/><g fill="#ffe000" stroke="none">${[100, 115, 130].map(x => `<circle cx="${x}" cy="${321 + (x - 75) * .5}" r="4"/>`).join('')}</g></g>`
  return `<svg class="machine" role="img" aria-label="A USDC coin looping back into a stack of copies" viewBox="0 0 620 580">
    <defs><pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><rect width="8" height="8" fill="#ffe000"/><rect width="3" height="8" fill="#151512"/></pattern></defs>
    <g stroke="#151512" stroke-width="4" stroke-linejoin="round" fill="none">
    <path d="M83 442L321 561L568 437L340 328Z" fill="#151512"/>
    ${layer(89)}
    ${layer(43)}
    ${layer(-3)}
    <path d="M75 289V226M541 289V226M308 403V345" stroke-dasharray="6 7" stroke-width="2.5"/>
    ${layer(-95)}
    <path d="M181 205L305 267L436 202L312 140Z" fill="#151512"/>
    <g transform="rotate(-19 308 140)">
      <ellipse cx="321" cy="146" rx="95" ry="120" fill="url(#hatch)"/>
      <ellipse cx="305" cy="138" rx="95" ry="120" fill="#fff"/>
      <ellipse cx="305" cy="138" rx="81" ry="104" stroke-width="2"/>
      <g stroke-width="10"><path d="M280 69C224 99 228 181 280 207M330 69C386 99 382 181 330 207"/>
      <path d="M332 113C328 78 273 87 280 119C286 144 337 126 331 164C326 194 280 189 276 163M305 76V94M305 183V201" stroke-width="13"/></g>
    </g>
    <path d="M467 127C690 78 484 336 150 302C-54 282 56 165 152 126" stroke-width="13"/>
    <path d="M106 109L171 108L138 174L141 132Z" fill="#151512"/>
    <path d="M137 29V87M108 58H166M556 51V95M534 73H578" stroke-width="7"/>
    <path d="M411 20L429 4M430 48L477 26M447 70L485 66" stroke-width="5"/>
    </g></svg>`
}

export function network(error: boolean, about: string, title = error ? 'Mainnet read failed' : 'Waiting for Stellar') {
  return `<div class="network ${error ? 'failed' : ''}"><svg aria-hidden="true" width="350" height="112" viewBox="0 0 350 112" fill="none" stroke="currentColor" stroke-width="3"><rect x="8" y="22" width="72" height="68" rx="8"/><rect x="270" y="22" width="72" height="68" rx="8"/><path d="M80 56H145M205 56H270"/>${error?'<path d="M161 42L189 70M161 70L189 42" class="cut"/>':'<circle cx="175" cy="56" r="12" fill="currentColor"/>'}</svg><span class="tag">${title}</span><p>${about}</p></div>`
}
