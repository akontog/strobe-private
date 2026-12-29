import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Accordion } from '../layouts/Accordion';
import { useSessionInputLogger } from '../activities/SessionLogContext';
import './GroupsAccordion.css';

const defaultGetRowKey = (participant, index) => participant.id || participant.sessionId || participant.username || participant.name || index;
const defaultGetDisplayName = (participant, fallbackName) => participant.username || participant.name || participant.displayName || fallbackName;
const defaultGetIsConnected = (participant) => participant && typeof participant.isConnected === 'boolean'
  ? participant.isConnected
  : participant && typeof participant.connected === 'boolean'
    ? participant.connected
    : true;

const hasTableConfiguration = ({ title, columns, headerGroups, emptyMessage, nameFallback, participants }) => (
  Boolean(title)
  || (Array.isArray(columns) && columns.length > 0)
  || (Array.isArray(headerGroups) && headerGroups.length > 0)
  || Boolean(emptyMessage)
  || Boolean(nameFallback)
  || participants !== undefined
);

const isResponsePresent = (value) => {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === 'string') {
    const normalized = value.trim();
    return !['', '-', '—', '–', '?'].includes(normalized);
  }
  if (typeof value === 'number') return true;
  if (Array.isArray(value)) return value.some(isResponsePresent);
  if (React.isValidElement(value)) {
    if (typeof value.props.formula === 'string') {
      return value.props.formula.replace(/\\[(),\s]/g, '').trim() !== '';
    }
    return isResponsePresent(value.props.children);
  }
  return Boolean(value);
};

export default function GroupsAccordion({
  title = '',
  icon = '',
  open = false,
  nameColumnLabel = '',
  nameHeaderControl = null,
  onFeedbackChange,
  participants,
  columns,
  headerGroups,
  emptyMessage = '',
  nameFallback = '',
  getRowKey = defaultGetRowKey,
  getDisplayName = defaultGetDisplayName,
  getIsConnected = defaultGetIsConnected,
  getRowStyle,
  tableClassName = '',
  role = 'student',
  studentName = '',
  activity = '',
  currentScore = 0,
  showAssignmentVisibility = false
}) {
  const { t } = useTranslation(['common', 'interface']);
  const sessionLogging = useSessionInputLogger();
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [sessionParticipants, setSessionParticipants] = useState([]);
  const [selectedActivityId, setSelectedActivityId] = useState('');
  const participantSnapshots = useRef(new Map());
  const isTeacher = role === 'teacher' || sessionLogging?.role === 'teacher';
  const liveRows = Array.isArray(participants) ? participants : [];
  const liveRowsRef = useRef(liveRows);
  const staleLiveSignature = useRef(null);
  liveRowsRef.current = liveRows;
  const activityId = selectedActivityId || (sessionLogging?.activeSessionId
    ? sessionLogging.activeActivityId
    : sessionLogging?.completedSession?.activityId) || '';
  const sessionKey = sessionLogging?.activeSessionId || sessionLogging?.completedSession?.sessionId || '';
  const snapshotKey = `${sessionLogging?.app || ''}:${sessionKey}:${activityId}`;
  const mergedByName = new Map();
  const liveSignature = JSON.stringify(liveRows);
  const visibleLiveRows = staleLiveSignature.current === liveSignature ? [] : liveRows;
  if (staleLiveSignature.current && staleLiveSignature.current !== liveSignature) staleLiveSignature.current = null;
  [...sessionParticipants, ...visibleLiveRows].forEach((participant) => {
    if (!participant) return;
    const name = String(participant.name || participant.username || participant.displayName || '').trim();
    if (!name) return;
    const key = name.toLocaleLowerCase();
    const previous = mergedByName.get(key) || {};
    mergedByName.set(key, {
      ...previous,
      ...participant,
      answers: { ...(previous.answers || {}), ...(participant.answers || {}) }
    });
  });
  const currentRows = [...mergedByName.values()];
  if (currentRows.length) participantSnapshots.current.set(snapshotKey, currentRows);
  const resolvedRows = currentRows.length ? currentRows : participantSnapshots.current.get(snapshotKey) || [];
  const resolvedColumns = Array.isArray(columns) ? columns : [];
  const resolvedHeaderGroups = Array.isArray(headerGroups) ? headerGroups : [];
  const shouldRenderTable = hasTableConfiguration({
    title,
    columns: resolvedColumns,
    headerGroups: resolvedHeaderGroups,
    emptyMessage,
    nameFallback,
    participants
  });

  useEffect(() => {
    if (isTeacher || !studentName || !activity || !Number.isFinite(Number(currentScore))) return undefined;
    const timer = window.setTimeout(() => {
      fetch('/api/scores/current', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: studentName,
          activity,
          currentScore: Number(currentScore),
          sessionId: sessionLogging?.activeSessionId || ''
        })
      }).catch(() => {});
    }, 250);
    return () => window.clearTimeout(timer);
  }, [activity, currentScore, isTeacher, sessionLogging?.activeSessionId, studentName]);

  useEffect(() => {
    const handleActivityChange = (event) => {
      setSelectedActivityId(String(event.detail?.activityId || ''));
      setSessionParticipants([]);
      participantSnapshots.current.clear();
      staleLiveSignature.current = JSON.stringify(liveRowsRef.current);
      fetch('/api/session-logs/completed/clear', { method: 'POST' }).catch(() => {});
    };
    const handleSessionStarted = () => {
      participantSnapshots.current.clear();
      setSessionParticipants([]);
      staleLiveSignature.current = JSON.stringify(liveRowsRef.current);
    };
    window.addEventListener('strobe:activity-changed', handleActivityChange);
    window.addEventListener('strobe:session-started', handleSessionStarted);
    return () => {
      window.removeEventListener('strobe:activity-changed', handleActivityChange);
      window.removeEventListener('strobe:session-started', handleSessionStarted);
    };
  }, []);

  useEffect(() => {
    if (!isTeacher || !sessionLogging?.app) {
      setSessionParticipants([]);
      return undefined;
    }
    let cancelled = false;
    let requestInFlight = false;
    const refreshStudents = async () => {
      if (requestInFlight) return;
      requestInFlight = true;
      try {
        const query = activityId ? `?activityId=${encodeURIComponent(activityId)}` : '';
        const response = await fetch(`/api/session-logs/active/${encodeURIComponent(sessionLogging.app)}/students${query}`, { cache: 'no-store' });
        const payload = response.ok ? await response.json() : null;
        if (!cancelled) setSessionParticipants(Array.isArray(payload?.students) ? payload.students : []);
      } catch {
        // Keep the last available session rows while the service reconnects.
      } finally {
        requestInFlight = false;
      }
    };
    refreshStudents();
    const timer = window.setInterval(refreshStudents, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activityId, isTeacher, sessionLogging?.app]);

  useEffect(() => {
    if (sessionLogging?.activeSessionId) participantSnapshots.current.clear();
  }, [sessionLogging?.activeSessionId]);

  if (!shouldRenderTable) return null;

  const rows = resolvedRows;
  const extraColumns = resolvedColumns.filter((column) => (
    sessionLogging?.scoreVisible !== false || !/score|grade/i.test(String(column.key || ''))
  ));
  const safeHeaderGroups = resolvedHeaderGroups;
  const totalColumns = 2 + extraColumns.length;
  const groupedSpanTotal = safeHeaderGroups.reduce((sum, group) => sum + (group.colSpan || 1), 0);
  const resolvedTitle = title || t('groupsTable', { ns: 'interface' });
  const resolvedIcon = icon || '👥';
  const resolvedEmptyMessage = emptyMessage || t('notAvailable');
  const resolvedFallback = nameFallback || t('student');

  async function updateFeedback(event) {
    const enabled = event.currentTarget.checked;
    const previous = Boolean(sessionLogging?.feedbackEnabled);
    setSettingsSaving(true);
    onFeedbackChange?.(enabled);
    try {
      await sessionLogging?.updateFeedbackEnabled?.(enabled);
    } catch {
      onFeedbackChange?.(previous);
    } finally {
      setSettingsSaving(false);
    }
  }

  async function updateScore(event) {
    setSettingsSaving(true);
    try {
      await sessionLogging?.updateScoreVisible?.(event.currentTarget.checked);
    } catch {
      // The session context restores the previous value when saving fails.
    } finally {
      setSettingsSaving(false);
    }
  }

  async function updateStatistics(event) {
    setSettingsSaving(true);
    try {
      await sessionLogging?.updateStatisticsVisible?.(event.currentTarget.checked);
    } catch {
      // The session context restores the previous value when saving fails.
    } finally {
      setSettingsSaving(false);
    }
  }

  async function updateAnswers(event) {
    setSettingsSaving(true);
    try {
      await sessionLogging?.updateAnswersVisible?.(event.currentTarget.checked);
    } finally {
      setSettingsSaving(false);
    }
  }

  async function updateAssignment(event) {
    setSettingsSaving(true);
    try {
      await sessionLogging?.updateAssignmentVisible?.(event.currentTarget.checked);
    } finally {
      setSettingsSaving(false);
    }
  }

  return (
    <Accordion title={resolvedTitle} icon={resolvedIcon} open={open}>
      <div className="groups-accordion__content">
        {isTeacher ? (
          <fieldset className="groups-accordion__visibility">
            <legend>{t('visibility', { ns: 'common' })}</legend>
            <label>
              <input type="checkbox" checked={sessionLogging?.scoreVisible !== false} disabled={settingsSaving} onChange={updateScore} />
              <img className="groups-accordion__visibility-icon" src="/icons/score-grid.svg" alt="" aria-hidden="true" />
              <span>{t('showScoreToStudents', { ns: 'common' })}</span>
            </label>
            <label>
              <input type="checkbox" checked={sessionLogging?.statisticsVisible !== false} disabled={settingsSaving} onChange={updateStatistics} />
              <img className="groups-accordion__visibility-icon" src="/icons/statistics-grid.svg" alt="" aria-hidden="true" />
              <span>{t('statistics', { ns: 'common' })}</span>
            </label>
            <label>
              <input type="checkbox" checked={Boolean(sessionLogging?.feedbackEnabled)} disabled={settingsSaving} onChange={updateFeedback} />
              <img className="groups-accordion__visibility-icon" src="/icons/feedback-grid.svg" alt="" aria-hidden="true" />
              <span>{t('enableFeedback', { ns: 'common' })}</span>
            </label>
            <label>
              <input type="checkbox" checked={sessionLogging?.answersVisible !== false} disabled={settingsSaving} onChange={updateAnswers} />
              <img className="groups-accordion__visibility-icon" src="/icons/answers-grid.svg" alt="" aria-hidden="true" />
              <span>{t('showAnswers', { ns: 'common' })}</span>
            </label>
            {showAssignmentVisibility ? (
              <label>
                <input type="checkbox" checked={sessionLogging?.assignmentVisible !== false} disabled={settingsSaving} onChange={updateAssignment} />
                <span>{t('showAssignment', { ns: 'common' })}</span>
              </label>
            ) : null}
          </fieldset>
        ) : null}
        <table className={`groups-accordion__table ${tableClassName}`.trim()}>
          <thead>
            {safeHeaderGroups.length > 0 && (
              <tr>
                <th aria-hidden="true" style={{ border: 'none', background: 'transparent', padding: 0 }}></th>
                <th aria-hidden="true" style={{ border: 'none', background: 'transparent', padding: 0 }}></th>
                {safeHeaderGroups.map((group, index) => (
                  <th
                    key={group.key || group.label || index}
                    colSpan={group.colSpan || 1}
                    style={group.style}
                    className={group.className || ''}
                  >
                    {group.label}
                  </th>
                ))}
                {Array.from({ length: Math.max(0, extraColumns.length - groupedSpanTotal) }).map((_, index) => (
                  <th
                    key={`header-group-gap-${index}`}
                    aria-hidden="true"
                    style={{ border: 'none', background: 'transparent', padding: 0 }}
                  ></th>
                ))}
              </tr>
            )}
            <tr>
              <th aria-label="Αύξων αριθμός">Α/Α</th>
              <th>
                <div style={{ display: 'grid', justifyItems: 'start', gap: '0.35rem' }}>
                  <span>{nameColumnLabel || t('groupName', { ns: 'common' })}</span>
                  <div className="groups-accordion__name-header-control">
                    {nameHeaderControl}
                  </div>
                </div>
              </th>
              {extraColumns.map((column, index) => (
                <th key={column.key || column.label || index}>{column.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={totalColumns} style={{ textAlign: 'center', opacity: 0.7 }}>
                  {resolvedEmptyMessage}
                </td>
              </tr>
            )}
            {rows.map((participant, index) => {
              const isConnected = getIsConnected(participant, index);
              const displayName = getDisplayName(participant, resolvedFallback, index);

              return (
                <tr key={getRowKey(participant, index)} style={typeof getRowStyle === 'function' ? getRowStyle(participant, index) : undefined}>
                  <td className="groups-accordion__row-number">{index + 1}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <span
                      className="green-dot"
                      title={isConnected ? t('connected') : t('disconnected')}
                      aria-label={isConnected ? t('connected') : t('disconnected')}
                      style={{
                        display: 'inline-block',
                        backgroundColor: isConnected ? '#22c55e' : '#9ca3af',
                        opacity: isConnected ? 1 : 0.85,
                        marginRight: '0.5rem'
                      }}
                    ></span>
                    {displayName}
                  </td>
                  {extraColumns.map((column, columnIndex) => {
                    const cellValue = typeof column.render === 'function'
                      ? column.render(participant, index, {
                        feedbackEnabled: Boolean(sessionLogging?.feedbackEnabled),
                        answersVisible: sessionLogging?.answersVisible !== false,
                        assignmentVisible: sessionLogging?.assignmentVisible !== false
                      })
                      : participant?.[column.field] ?? '-';
                    const isScoreColumn = /score|grade/i.test(String(column.key || ''));
                    const isAssignmentColumn = column.key === 'assigned-angle';
                    const answered = typeof column.hasResponse === 'function'
                      ? Boolean(column.hasResponse(participant, index, cellValue))
                      : isResponsePresent(cellValue);
                    const feedbackEnabled = Boolean(sessionLogging?.feedbackEnabled);
                    const answersVisible = sessionLogging?.answersVisible !== false;
                    const isCorrect = typeof column.isCorrect === 'function'
                      ? Boolean(column.isCorrect(participant, index, cellValue))
                      : null;
                    const feedbackMark = isCorrect === null ? null : (
                      <strong aria-label={isCorrect ? 'Correct' : 'Incorrect'} style={{ color: isCorrect ? '#15803d' : '#b91c1c', marginLeft: '0.35rem' }}>
                        {isCorrect ? '\u2713' : '\u2717'}
                      </strong>
                    );

                    return (
                      <td
                        key={column.key || column.label || columnIndex}
                        className={column.className || ''}
                        style={column.style}
                      >
                        {isAssignmentColumn ? (sessionLogging?.assignmentVisible !== false ? cellValue : (
                          <span
                            className={answered ? 'groups-accordion__answered' : 'groups-accordion__unanswered'}
                            title={answered ? t('answered', { ns: 'common' }) : ''}
                            aria-label={answered ? t('answered', { ns: 'common' }) : t('notAnswered', { ns: 'common' })}
                          >
                            {answered ? '\u25CF' : '\u2013'}
                          </span>
                        )) : isScoreColumn || column.isAnswer === false ? cellValue : !answersVisible ? (
                          <span
                            className={answered ? 'groups-accordion__answered' : 'groups-accordion__unanswered'}
                            title={answered ? t('answered', { ns: 'common' }) : ''}
                            aria-label={answered ? t('answered', { ns: 'common' }) : t('notAnswered', { ns: 'common' })}
                          >
                            {answered ? '\u25CF' : '\u2013'}
                          </span>
                        ) : feedbackEnabled ? <>{cellValue}{answered ? feedbackMark : null}</> : cellValue}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {rows.length > 0 && sessionLogging?.statisticsVisible !== false ? (
              <tr className="groups-accordion__totals-row">
                <td aria-hidden="true"></td>
                <th scope="row">Σωστά / λάθη ({rows.length})</th>
                {extraColumns.map((column, columnIndex) => {
                  if (typeof column.isCorrect !== 'function' || /score|grade/i.test(String(column.key || ''))) {
                    return <td key={column.key || column.label || columnIndex}>—</td>;
                  }
                  const counts = rows.reduce((result, participant, index) => {
                    const value = typeof column.render === 'function'
                      ? column.render(participant, index, {
                        feedbackEnabled: Boolean(sessionLogging?.feedbackEnabled),
                        answersVisible: sessionLogging?.answersVisible !== false,
                        assignmentVisible: sessionLogging?.assignmentVisible !== false
                      })
                      : participant?.[column.field];
                    const answered = typeof column.hasResponse === 'function'
                      ? Boolean(column.hasResponse(participant, index, value))
                      : isResponsePresent(value);
                    if (!answered) return result;
                    if (column.isCorrect(participant, index, value)) result.correct += 1;
                    else result.incorrect += 1;
                    return result;
                  }, { correct: 0, incorrect: 0 });
                  return <td key={column.key || column.label || columnIndex} aria-label={`${counts.correct} σωστές, ${counts.incorrect} λανθασμένες`}>
                    <span className="groups-accordion__correct-count">{counts.correct} ✓</span>
                    <span aria-hidden="true"> / </span>
                    <span className="groups-accordion__incorrect-count">{counts.incorrect} ✗</span>
                  </td>;
                })}
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </Accordion>
  );
}

export const createPlacementGroupColumns = (groups = [], items = [], getPlacement) => (
  (Array.isArray(groups) ? groups : []).map((group) => ({
    key: `placement-group-${group.id}`,
    label: group.title || group.id,
    isAnswer: false,
    hasResponse: (student) => (Array.isArray(items) ? items : []).some((item) => getPlacement?.(student, item) === group.id),
    isCorrect: (student) => {
      const expectedItems = (Array.isArray(items) ? items : []).filter((item) => (item.correctGroupId || item.correctRegionId) === group.id);
      if (expectedItems.length === 0) return false;
      const placedItems = items.filter((item) => getPlacement?.(student, item) === group.id);
      return placedItems.length === expectedItems.length
        && expectedItems.every((item) => placedItems.some((placedItem) => placedItem.id === item.id));
    },
    render: (student, _index, { feedbackEnabled = false, answersVisible = true } = {}) => {
      const placedItems = (Array.isArray(items) ? items : [])
        .filter((item) => typeof getPlacement === 'function' && getPlacement(student, item) === group.id);
      if (!answersVisible && !feedbackEnabled) {
        return items.some((item) => Boolean(getPlacement?.(student, item))) ? '\u25CF' : '\u2013';
      }
      if (placedItems.length === 0) return '\u2013';

      return (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '0.3rem 0.7rem', whiteSpace: 'normal' }}>
          {placedItems.map((item) => (
            <span key={item.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
              {answersVisible ? (typeof item.content === 'string' ? item.content : item.label || item.content?.label || item.id) : null}
              {feedbackEnabled && item.correctGroupId ? (
                <strong style={{ color: item.correctGroupId === group.id ? '#15803d' : '#b91c1c' }}>
                  {item.correctGroupId === group.id ? '\u2713' : '\u2717'}
                </strong>
              ) : null}
            </span>
          ))}
        </div>
      );
    }
  }))
);

export const createNeuralLabColumns = ({ i1, i2, threshold = 5 }) => [
  {
    key: 'i1',
    label: 'i₁ (ρόδες)',
    render: () => <>{i1} <span className="icon-in-table">🛞</span></>
  },
  {
    key: 'w1',
    label: 'w₁',
    className: 'weight-value',
    style: { background: '#ef4444', color: 'white' },
    render: (student) => student.weights?.w1 ?? '-'
  },
  {
    key: 'i2',
    label: 'i₂ (μηχανές)',
    render: () => <>{i2} <span className="icon-in-table">⚙️</span></>
  },
  {
    key: 'w2',
    label: 'w₂',
    className: 'weight-value',
    style: { background: '#ef4444', color: 'white' },
    render: (student) => student.weights?.w2 ?? '-'
  },
  {
    key: 'sum',
    label: 'άθροισμα',
    render: (student) => student.total ?? '-'
  },
  {
    key: 'classification',
    label: 'κατάταξη',
    render: (student) => {
      const total = Number(student.total);
      if (!Number.isFinite(total)) return '-';
      return total >= threshold ? '✅' : '❌';
    }
  }
];

export const createBuffonColumns = () => [
  { key: 'estimate', label: 'π εκτίμηση', render: (student) => student.piEstimate ?? '-' },
  { key: 'error', label: 'σφάλμα', render: (student) => student.error ?? '-' },
  { key: 'drops', label: 'ρίψεις', render: (student) => student.drops ?? '-' },
  { key: 'hits', label: 'επιτυχίες', render: (student) => student.hits ?? '-' },
  { key: 'misses', label: 'αστοχίες', render: (student) => student.misses ?? '-' }
];

export const createGeometryColumns = () => [
  { key: 'x', label: 'x', render: (student) => student.x ?? '-' },
  { key: 'y', label: 'y', render: (student) => student.y ?? '-' },
  { key: 'source', label: 'πηγή', render: (student) => student.source ?? '-' }
];

