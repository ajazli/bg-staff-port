export const CREWS = [
  { id: 'kitchen', label: 'Kitchen crew' },
  { id: 'service', label: 'Service crew' },
  { id: '',        label: 'Crew not set' },
]

// Splits [id, user] pairs into kitchen, service and not set, leaving out empty groups.
export const byCrew = (people) => CREWS
  .map((c) => ({ ...c, people: people.filter(([, u]) => (u.crew || '') === c.id) }))
  .filter((c) => c.people.length)
