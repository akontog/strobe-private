import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { readIdentityName } from '../menu/identityStorage';

const SessionLogContext = createContext(null);

export function SessionLogProvider({
  app, // App identifier used to load the active session.
  role = 'student', // Current user role for session permissions.
  sessionId: suppliedSessionId = null, // Optional session ID supplied by the parent.
  children // Components that receive session context.
}) {
  const [activeSessionId, setActiveSessionId] = useState(suppliedSessionId);
  const [activeActivity, setActiveActivity] = useState('');
  const [activeActivityId, setActiveActivityId] = useState('');
  const [completedSession, setCompletedSession] = useState(null);
  const [chatEnabled, setChatEnabled] = useState(false);
  const [scoreVisible, setScoreVisible] = useState(true);
  const [statisticsVisible, setStatisticsVisible] = useState(true);
  const [feedbackEnabled, setFeedbackEnabled] = useState(false);
  const [answersVisible, setAnswersVisible] = useState(true);
  const [assignmentVisible, setAssignmentVisible] = useState(true);
  const [studentName, setStudentName] = useState(() => readIdentityName(''));
  const joinedSessionRef = useRef('');
  const previousAppRef = useRef(app);

  useEffect(() => {
    const previousApp = previousAppRef.current;
    previousAppRef.current = app;
    if (role !== 'teacher' || !previousApp || previousApp === app) return;

    let cancelled = false;
    const closePreviousSession = async () => {
      try {
        const activeResponse = await fetch(`/api/session-logs/active/${encodeURIComponent(previousApp)}`, { cache: 'no-store' });
        const activePayload = activeResponse.ok ? await activeResponse.json() : null;
        const sessionId = activePayload?.sessionId;
        if (!sessionId || cancelled) return;

        const response = await fetch(`/teacher/sessions/${encodeURIComponent(sessionId)}/end`, { method: 'POST' });
        if (!response.ok && response.status !== 404) throw new Error('Could not end the previous session.');
        window.dispatchEvent(new CustomEvent('strobe:session-ended', { detail: { sessionId } }));
      } catch (error) {
        console.error('Unable to end the previous workshop session:', error);
      }
    };

    closePreviousSession();
    return () => { cancelled = true; };
  }, [app, role]);

  useEffect(() => {
    const refreshIdentity = (event) => setStudentName(String(event.detail?.name || readIdentityName('')).trim());
    window.addEventListener('strobe:identity-change', refreshIdentity);
    return () => window.removeEventListener('strobe:identity-change', refreshIdentity);
  }, []);

  useEffect(() => {
    if (role !== 'student' || !studentName) return undefined;
    const sendPresence = () => fetch('/api/session-logs/presence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: studentName, app: app || '' })
    }).catch(() => {});
    sendPresence();
    const timer = window.setInterval(sendPresence, 5000);
    return () => window.clearInterval(timer);
  }, [app, role, studentName]);

  useEffect(() => {
    setActiveSessionId(suppliedSessionId || null);
    if (!app) return undefined;
    let cancelled = false;
    let requestInFlight = false;
    let timer;
    async function findActiveSession() {
      if (requestInFlight) return;
      requestInFlight = true;
      try {
        const response = await fetch(`/api/session-logs/active/${encodeURIComponent(app)}`, { cache: 'no-store' });
        if (!response.ok) return;
        const payload = await response.json();
        if (!cancelled) {
          setActiveSessionId(payload?.sessionId || null);
          setActiveActivity(String(payload?.activity || ''));
          setActiveActivityId(String(payload?.activityId || app));
          setCompletedSession(payload?.completedSession && typeof payload.completedSession === 'object' ? payload.completedSession : null);
          setChatEnabled(Boolean(payload?.chatEnabled));
          setScoreVisible(payload?.scoreVisible !== false);
          setStatisticsVisible(payload?.statisticsVisible !== false);
          setFeedbackEnabled(Boolean(payload?.feedbackEnabled));
          setAnswersVisible(payload?.answersVisible !== false);
          setAssignmentVisible(payload?.assignmentVisible !== false);
        }
      } catch {
        // Keep checking while the student page is open.
      } finally {
        requestInFlight = false;
      }
    }
    findActiveSession();
    timer = window.setInterval(findActiveSession, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [app, suppliedSessionId]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const studentWaiting = role === 'student' && Boolean(app && !activeSessionId) && app !== 'cartesian-plane-collab';
    document.body.classList.toggle('session-not-started-student', studentWaiting);
    return () => document.body.classList.remove('session-not-started-student');
  }, [activeSessionId, app, role]);

  useEffect(() => {
    const handleSessionEnded = (event) => {
      const endedSessionId = event.detail?.sessionId;
      setActiveSessionId((current) => !endedSessionId || current === endedSessionId ? null : current);
    };
    window.addEventListener('strobe:session-ended', handleSessionEnded);
    return () => window.removeEventListener('strobe:session-ended', handleSessionEnded);
  }, []);

  useEffect(() => {
    if (role !== 'student' || !activeSessionId || !studentName) return;
    if (joinedSessionRef.current === activeSessionId) return;
    joinedSessionRef.current = activeSessionId;
    fetch(`/api/session-logs/${encodeURIComponent(activeSessionId)}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'student.joined', student: studentName })
    }).then((response) => {
      if (!response.ok) joinedSessionRef.current = '';
    }).catch(() => {
      joinedSessionRef.current = '';
    });
  }, [activeSessionId, role, studentName]);

  const logEvent = useCallback((event, activity, data) => {
    if (!activeSessionId) return;
    const student = readIdentityName('Student');
    fetch(`/api/session-logs/${encodeURIComponent(activeSessionId)}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event,
        student,
        activity: activity || app || 'unknown',
        data
      })
    }).catch(() => {});
  }, [activeSessionId, app]);

  const endSession = useCallback(async () => {
    if (role !== 'teacher' || !app) return;
    const activeResponse = await fetch(`/api/session-logs/active/${encodeURIComponent(app)}`, { cache: 'no-store' });
    const activePayload = activeResponse.ok ? await activeResponse.json() : null;
    const sessionId = activePayload?.sessionId || activeSessionId;
    if (sessionId) {
      const response = await fetch(`/teacher/sessions/${encodeURIComponent(sessionId)}/end`, { method: 'POST' });
      if (!response.ok && response.status !== 404) throw new Error('Could not end the current session.');
    }
    setActiveSessionId(null);
    setActiveActivity('');
    setActiveActivityId(app);
    window.dispatchEvent(new CustomEvent('strobe:session-ended', { detail: { sessionId } }));
  }, [activeSessionId, app, role]);

  const updateActivity = useCallback(async (activity, activityId) => {
    if (role !== 'teacher' || !activeSessionId || !activity) return;
    setActiveActivityId(String(activityId || app));
    const response = await fetch(`/teacher/sessions/${encodeURIComponent(activeSessionId)}/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activity, activityId })
    });
    if (!response.ok) throw new Error('Could not update the session activity.');
  }, [activeSessionId, app, role]);

  const canEdit = role === 'teacher' || Boolean(activeSessionId);

  const updateChatEnabled = useCallback(async (enabled) => {
    if (!app || role !== 'teacher') return;
    const previous = chatEnabled;
    setChatEnabled(Boolean(enabled));
    try {
      const response = await fetch(`/api/session-logs/active/${encodeURIComponent(app)}/chat/settings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled, activityId: activeActivityId || app })
      });
      if (!response.ok) throw new Error('Could not update chat setting.');
      const payload = await response.json();
      setChatEnabled(Boolean(payload.enabled));
    } catch (error) {
      setChatEnabled(previous);
      throw error;
    }
  }, [activeActivityId, app, chatEnabled, role]);

  const updateScoreVisible = useCallback(async (visible) => {
    if (!app || role !== 'teacher') return;
    const previous = scoreVisible;
    setScoreVisible(Boolean(visible));
    try {
      const response = await fetch(`/api/session-logs/active/${encodeURIComponent(app)}/score/settings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visible, activityId: activeActivityId || app })
      });
      if (!response.ok) throw new Error('Could not update score visibility.');
      const payload = await response.json();
      setScoreVisible(Boolean(payload.visible));
    } catch (error) {
      setScoreVisible(previous);
      throw error;
    }
  }, [activeActivityId, app, role, scoreVisible]);

  const updateFeedbackEnabled = useCallback(async (enabled) => {
    if (!app || role !== 'teacher') return;
    const previous = feedbackEnabled;
    setFeedbackEnabled(Boolean(enabled));
    try {
      const response = await fetch(`/api/session-logs/active/${encodeURIComponent(app)}/feedback/settings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled, activityId: activeActivityId || app })
      });
      if (!response.ok) throw new Error('Could not update feedback setting.');
      const payload = await response.json();
      setFeedbackEnabled(Boolean(payload.enabled));
    } catch (error) {
      setFeedbackEnabled(previous);
      throw error;
    }
  }, [activeActivityId, app, feedbackEnabled, role]);

  const updateStatisticsVisible = useCallback(async (visible) => {
    if (!app || role !== 'teacher') return;
    const previous = statisticsVisible;
    setStatisticsVisible(Boolean(visible));
    try {
      const response = await fetch(`/api/session-logs/active/${encodeURIComponent(app)}/statistics/settings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visible, activityId: activeActivityId || app })
      });
      if (!response.ok) throw new Error('Could not update statistics visibility.');
      const payload = await response.json();
      setStatisticsVisible(Boolean(payload.visible));
    } catch (error) {
      setStatisticsVisible(previous);
      throw error;
    }
  }, [activeActivityId, app, role, statisticsVisible]);

  const updateAnswersVisible = useCallback(async (visible) => {
    if (!app || role !== 'teacher') return;
    const previous = answersVisible;
    setAnswersVisible(Boolean(visible));
    try {
      const response = await fetch('/api/session-logs/active/' + encodeURIComponent(app) + '/answers/settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visible, activityId: activeActivityId || app })
      });
      if (!response.ok) throw new Error('Could not update answer visibility.');
      const payload = await response.json();
      setAnswersVisible(Boolean(payload.visible));
    } catch (error) {
      setAnswersVisible(previous);
      throw error;
    }
  }, [activeActivityId, answersVisible, app, role]);

  const updateAssignmentVisible = useCallback(async (visible) => {
    if (!app || role !== 'teacher') return;
    const previous = assignmentVisible;
    setAssignmentVisible(Boolean(visible));
    try {
      const response = await fetch(`/api/session-logs/active/${encodeURIComponent(app)}/assignment/settings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visible, activityId: activeActivityId || app })
      });
      if (!response.ok) throw new Error('Could not update assignment visibility.');
      const payload = await response.json();
      setAssignmentVisible(Boolean(payload.visible));
    } catch (error) {
      setAssignmentVisible(previous);
      throw error;
    }
  }, [activeActivityId, app, assignmentVisible, role]);

  return (
    <SessionLogContext.Provider value={{ logEvent, canEdit, app, role, activeSessionId, activeActivity, activeActivityId, completedSession, chatEnabled, scoreVisible, statisticsVisible, feedbackEnabled, answersVisible, assignmentVisible, endSession, updateActivity, updateChatEnabled, updateScoreVisible, updateStatisticsVisible, updateFeedbackEnabled, updateAnswersVisible, updateAssignmentVisible }}>
      {children}
    </SessionLogContext.Provider>
  );
}

export function useSessionInputLogger() {
  return useContext(SessionLogContext);
}
