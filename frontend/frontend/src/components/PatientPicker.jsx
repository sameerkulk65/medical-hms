import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { fullName, useDebounced } from '../hooks';

// Type-ahead patient search. Calls onSelect with the chosen patient record.
export default function PatientPicker({ value, onSelect, disabled }) {
  const [text, setText] = useState('');
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState('');
  const query = useDebounced(text, 300);

  useEffect(() => {
    let cancelled = false;

    if (!open || query.trim().length < 2) {
      return undefined;
    }

    api('/patients', { params: { search: query.trim(), limit: 8 } })
      .then(res => {
        if (!cancelled) {
          setResults(res.patients || []);
          setFailed('');
        }
      })
      .catch(err => {
        if (!cancelled) setFailed(err.message);
      });

    return () => {
      cancelled = true;
    };
  }, [query, open]);

  if (value) {
    return (
      <div className="hms-inline-form">
        <strong>{fullName(value)}</strong>
        <span className="hms-muted">{value.uhid}</span>
        {!disabled && <button type="button" className="hms-btn small ghost" onClick={() => onSelect(null)}>Change</button>}
      </div>
    );
  }

  return (
    <div>
      <input
        className="hms-input"
        value={text}
        placeholder="Type at least 2 letters of the name or UHID"
        onChange={event => { setText(event.target.value); setOpen(true); }}
        aria-label="Search patient"
      />
      {failed && <small className="hms-muted">{failed}</small>}
      {open && query.trim().length >= 2 && !failed && (
        <div className="hms-table-wrap" style={{ marginTop: 6 }}>
          {results.length === 0 ? (
            <p className="hms-count">No matching patients.</p>
          ) : (
            <table className="hms-table">
              <tbody>
                {results.map(patient => (
                  <tr key={patient.id}>
                    <td>{patient.uhid}</td>
                    <td>{fullName(patient)}</td>
                    <td className="actions">
                      <button type="button" className="hms-btn small primary" onClick={() => { onSelect(patient); setOpen(false); setText(''); }}>Select</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
