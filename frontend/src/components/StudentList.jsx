import { Eye, Pencil, Trash2 } from 'lucide-react';
import { getInitials } from '../utils/validation';

export default function StudentList({
  students,
  onViewDetails,
  onEditRequest,
  onDeleteRequest,
  canManage = true,
}) {
  return (
    <div className="smd-table-wrap">
      <table className="smd-table">
        <thead>
          <tr>
            <th scope="col">Student</th>
            <th scope="col">ID</th>
            <th scope="col">Email</th>
            <th scope="col">Department</th>
            <th scope="col">Phone</th>
            <th scope="col">Username</th>
            <th scope="col">City</th>
            <th scope="col" className="smd-table__actions-col">
              Action
            </th>
          </tr>
        </thead>
        <tbody>
          {students.map((student) => {
            const email = student.email?.trim();
            const department =
              typeof student.department === 'string' ? student.department.trim() : '';
            const phone = student.phone?.trim();
            const username = student.username?.trim();
            const city = student.city?.trim();

            return (
              <tr key={student.id}>
                <td>
                  <div className="smd-table__student">
                    <span className="smd-avatar smd-avatar--sm" aria-hidden="true">
                      {getInitials(student.name)}
                    </span>
                    <span className="smd-table__name">{student.name}</span>
                  </div>
                </td>
                <td className="smd-table__id">{student.id}</td>
                <td className={email ? 'smd-table__email' : 'smd-table__muted'}>
                  {email || 'Not provided'}
                </td>
                <td className={department ? undefined : 'smd-table__muted'}>
                  {department || 'Not specified'}
                </td>
                <td className={phone ? 'smd-table__nowrap' : 'smd-table__muted'}>
                  {phone || 'Not provided'}
                </td>
                <td className={username ? undefined : 'smd-table__muted'}>
                  {username ? `@${username}` : 'Not provided'}
                </td>
                <td className={city ? undefined : 'smd-table__muted'}>
                  {city || 'Not provided'}
                </td>
                <td className="smd-table__actions-col">
                  <div className="smd-table__actions">
                    <button
                      type="button"
                      className="smd-btn smd-btn--secondary smd-btn--sm"
                      onClick={() => onViewDetails(student)}
                      aria-label={`View details for ${student.name}`}
                    >
                      <Eye size={15} strokeWidth={1.85} aria-hidden="true" />
                      <span>View details</span>
                    </button>
                    {canManage && onEditRequest && (
                      <button
                        type="button"
                        className="smd-btn smd-btn--secondary smd-btn--sm"
                        onClick={() => onEditRequest(student)}
                        aria-label={`Edit ${student.name}`}
                      >
                        <Pencil size={14} strokeWidth={1.85} aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    )}
                    {canManage && onDeleteRequest && (
                      <button
                        type="button"
                        className="smd-btn smd-btn--danger-ghost smd-btn--sm"
                        onClick={() => onDeleteRequest(student)}
                        aria-label={`Delete ${student.name}`}
                      >
                        <Trash2 size={15} strokeWidth={1.85} aria-hidden="true" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
