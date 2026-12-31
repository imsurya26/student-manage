import { AtSign, Building2, Eye, Mail, MapPin, Pencil, Phone, Trash2 } from 'lucide-react';
import { getInitials } from '../utils/validation';

export default function StudentCard({
  student,
  onViewDetails,
  onEditRequest,
  onDeleteRequest,
  canManage = true,
}) {
  const email = student.email?.trim();
  const department = typeof student.department === 'string' ? student.department.trim() : '';
  const phone = student.phone?.trim();
  const username = student.username?.trim();
  const city = student.city?.trim();

  return (
    <article className="smd-card">
      <div className="smd-card__header">
        <div className="smd-avatar" aria-hidden="true">
          {getInitials(student.name)}
        </div>
        <div className="smd-card__identity">
          <h3 className="smd-card__name">{student.name}</h3>
          <span className="smd-card__id">ID {student.id}</span>
        </div>
      </div>

      <dl className="smd-card__details">
        <div className="smd-card__row">
          <dt className="smd-card__term">
            <Mail size={15} strokeWidth={1.85} aria-hidden="true" />
            <span className="sr-only">Email</span>
          </dt>
          <dd className={email ? 'smd-card__value' : 'smd-card__value smd-card__value--muted'}>
            {email || 'Not provided'}
          </dd>
        </div>

        <div className="smd-card__row">
          <dt className="smd-card__term">
            <Building2 size={15} strokeWidth={1.85} aria-hidden="true" />
            <span className="sr-only">Department</span>
          </dt>
          <dd
            className={
              department ? 'smd-card__value' : 'smd-card__value smd-card__value--muted'
            }
          >
            {department || 'Not specified'}
          </dd>
        </div>

        <div className="smd-card__row">
          <dt className="smd-card__term">
            <Phone size={15} strokeWidth={1.85} aria-hidden="true" />
            <span className="sr-only">Phone</span>
          </dt>
          <dd className={phone ? 'smd-card__value' : 'smd-card__value smd-card__value--muted'}>
            {phone || 'Not provided'}
          </dd>
        </div>

        <div className="smd-card__row">
          <dt className="smd-card__term">
            <AtSign size={15} strokeWidth={1.85} aria-hidden="true" />
            <span className="sr-only">Username</span>
          </dt>
          <dd className={username ? 'smd-card__value' : 'smd-card__value smd-card__value--muted'}>
            {username ? `@${username}` : 'Not provided'}
          </dd>
        </div>

        <div className="smd-card__row">
          <dt className="smd-card__term">
            <MapPin size={15} strokeWidth={1.85} aria-hidden="true" />
            <span className="sr-only">City</span>
          </dt>
          <dd className={city ? 'smd-card__value' : 'smd-card__value smd-card__value--muted'}>
            {city || 'Not provided'}
          </dd>
        </div>
      </dl>

      <div className="smd-card__footer">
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
    </article>
  );
}
