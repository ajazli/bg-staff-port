import { Fragment } from 'react'
import { byCrew } from '../../crew'

// The rows of a table of staff, under Kitchen, Service and "Crew not set" headings.
export default function CrewRows({ staff, columns, children }) {
  return byCrew(staff).map((group) => (
    <Fragment key={group.id}>
      <tr className="crew-row"><th scope="rowgroup" colSpan={columns}><span>{group.label} ({group.people.length})</span></th></tr>
      {group.people.map(children)}
    </Fragment>
  ))
}
