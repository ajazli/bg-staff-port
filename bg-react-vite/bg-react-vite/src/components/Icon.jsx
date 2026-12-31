const PATHS = {
  home:     'M3 11l9-8 9 8v10h-6v-6H9v6H3z',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v5M16 3v5',
  document: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7',
  menu:     'M4 6h16M4 12h16M4 18h16',
  chart:    'M4 4v16h16M9 16v-4M13 16V8M17 16v-6',
  people:   'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21v-2a5 5 0 015-5h4a5 5 0 015 5v2M16 3.5a4 4 0 010 7M18 14.5a5 5 0 014 4.5v2',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  swap:     'M4 8h14l-4-4M20 16H6l4 4',
  cup:      'M4 6h13v7a5 5 0 01-5 5H9a5 5 0 01-5-5zM17 8h2a2 2 0 010 5h-2',
  person:   'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',
}
export default function Icon({ name, size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
  )
}
