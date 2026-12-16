import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import '../../shared/i18n';
import FullScreenButton from '../../shared/components/primitives/FullScreenButton';
import TheoryButton from '../../shared/components/primitives/TheoryButton';
import {
  Accordion,
  ActivitiesAccordion,
  GroupsAccordion,
  HeroTitle,
  MathFormula,
  GroupingDragDrop,
  PlacementBoard,
  OrderingBoard,
  AlgebraTiles,
  readIdentityName,
  SharedCommonZoneLayout,
  InputGrid,
  CollaborativeGeoGebra
} from '../../shared/components';
import { useSessionInputLogger } from '../../shared/components/activities/SessionLogContext';
import storedActivityData from './data/activities.json';
const standaloneActivityDocuments = Object.values(import.meta.glob('./data/activities/*.json', { eager: true, import: 'default' }));
import { resolveWorkshopDocument } from '../../shared/components/activities/activityDocument';
import WidgetRenderer from '../../shared/components/widgets/WidgetRenderer';
import './App.css';

const activityData = resolveWorkshopDocument(storedActivityData, standaloneActivityDocuments);

const { activities: ACTIVITY_LIBRARY } = activityData;

const AREA_TILE_TYPES = ['one', 'x', 'y', 'x2', 'xy', 'y2'];

function getActivityAnswers(student) {
  const activityId = String(student.activityId || '');
  const activityKey = activityId.replace(/^identities:/, '');
  const activitySuffix = activityKey.split(':').pop();
  return student.answers?.[activityId]
    || student.answers?.[activityKey]
    || student.answers?.[activitySuffix]
    || {};
}

function getStudentOrdering(student, rowId) {
  const answers = getActivityAnswers(student);
  const savedOrder = answers[`ordering:${rowId}`] ?? answers.orderings?.[rowId];
  if (Array.isArray(savedOrder)) return savedOrder.map(String);
  if (typeof savedOrder !== 'string') return null;
  try {
    const parsedOrder = JSON.parse(savedOrder);
    return Array.isArray(parsedOrder) ? parsedOrder.map(String) : null;
  } catch {
    return null;
  }
}

function getIdentityPromptLabel(variant) {
  const label = String(variant?.label || '');
  const equalsIndex = label.indexOf('=');
  return equalsIndex >= 0 ? `${label.slice(0, equalsIndex).trim()} =` : label;
}

function getIdentityExpansionPreview(exercise, answers) {
  const terms = (exercise?.previewTerms || []).flatMap((term) => {
    const rawValue = String(answers?.[term.fieldId] ?? '').trim().replace(',', '.');
    if (!rawValue) return [];
    const coefficient = Number(rawValue);
    if (!Number.isFinite(coefficient) || coefficient === 0) return [];
    const magnitude = Math.abs(coefficient);
    const variable = term.variable
      ? `${term.variable}${term.exponent && Number(term.exponent) !== 1 ? `^{${term.exponent}}` : ''}`
      : '';
    const coefficientText = variable && magnitude === 1 ? '' : String(magnitude);
    return [{ sign: coefficient < 0 ? '-' : '+', body: `${coefficientText}${variable}` || '1' }];
  });

  if (!terms.length) return '';
  return terms.map((term, index) => (
    `${index === 0 ? (term.sign === '-' ? '-' : '') : ` ${term.sign} `}${term.body}`
  )).join('');
}

function getAreaTileRegionTotals(tiles) {
  const regions = Object.fromEntries(['top', 'left', 'center'].map((region) => [
    region,
    Object.fromEntries(AREA_TILE_TYPES.map((type) => [type, 0]))
  ]));

  (Array.isArray(tiles) ? tiles : []).forEach((tile) => {
    const x = Number(tile.x) || 0;
    const y = Number(tile.y) || 0;
    const region = y < 4 && x >= 6
      ? 'top'
      : y >= 4 && x < 6
        ? 'left'
        : y >= 4 && x >= 6
          ? 'center'
          : '';
    if (region && AREA_TILE_TYPES.includes(tile.type)) {
      regions[region][tile.type] += tile.sign < 0 ? -1 : 1;
    }
  });

  return regions;
}

function hasAreaTileInRegion(tiles, targetRegion) {
  return (Array.isArray(tiles) ? tiles : []).some((tile) => {
    const x = Number(tile.x) || 0;
    const y = Number(tile.y) || 0;
    const region = y < 4 && x >= 6
      ? 'top'
      : y >= 4 && x < 6
        ? 'left'
        : y >= 4 && x >= 6
          ? 'center'
          : '';
    return region === targetRegion && AREA_TILE_TYPES.includes(tile.type);
  });
}

function getAreaTileExpression(tiles, targetRegion) {
  const totals = getAreaTileRegionTotals(tiles)[targetRegion];
  const terms = [
    ['x2', 'a^2'], ['xy', 'ab'], ['y2', 'b^2'], ['x', 'a'], ['y', 'b'], ['one', '']
  ].flatMap(([type, variable]) => {
    const coefficient = totals[type];
    if (!coefficient) return [];
    const magnitude = Math.abs(coefficient);
    const body = variable
      ? `${magnitude === 1 ? '' : magnitude}${variable}`
      : String(magnitude);
    return [{ sign: coefficient < 0 ? '-' : '+', body }];
  });

  if (!terms.length) return '0';
  return terms.map((term, index) => `${index === 0 ? (term.sign === '-' ? '-' : '') : ` ${term.sign} `}${term.body}`).join('');
}

function getIdentityAreaTileResults(tiles, identityVariantId, tileScoring = {}) {
  const actualRegions = getAreaTileRegionTotals(tiles);
  const sumFactor = { x: 1, y: 1 };
  const differenceFactor = { x: 1, y: -1 };
  const expectedRegions = identityVariantId === 'difference-square'
    ? {
      top: differenceFactor,
      left: differenceFactor,
      center: { x2: 1, xy: -2, y2: 1 }
    }
    : identityVariantId === 'sum-difference'
      ? {
        top: [sumFactor, differenceFactor],
        left: [sumFactor, differenceFactor],
        center: { x2: 1, y2: -1 }
      }
      : tileScoring.regions || {};
  const pointsPerRegion = Number(tileScoring.pointsPerRegion) || 1;
  const matches = (region, expected) => AREA_TILE_TYPES.every((type) => (
    Number(actualRegions[region]?.[type] || 0) === Number(expected?.[type] || 0)
  ));
  const correct = {};

  if (identityVariantId === 'sum-difference') {
    const topSum = matches('top', sumFactor);
    const topDifference = matches('top', differenceFactor);
    const leftSum = matches('left', sumFactor);
    const leftDifference = matches('left', differenceFactor);
    const oppositeFactors = (topSum && leftDifference) || (topDifference && leftSum);
    correct.top = oppositeFactors || topSum || topDifference;
    correct.left = oppositeFactors || (!correct.top && (leftSum || leftDifference));
    correct.center = matches('center', expectedRegions.center);
  } else {
    Object.entries(expectedRegions).forEach(([region, expected]) => {
      correct[region] = matches(region, expected);
    });
  }

  return {
    correct,
    score: Object.values(correct).filter(Boolean).length * pointsPerRegion
  };
}

function computeActivityScore(activity, answers, identityVariantId) {
  if (activity?.resultMode === 'identityOrdering') {
    const pointsForCorrect = activity.scoreCorrect ?? 1;
    return (activity.rows || []).reduce((score, row) => {
      const currentOrder = getStudentOrdering({ answers: { [activity.id]: answers }, activityId: activity.id }, row.id);
      if (!Array.isArray(currentOrder)) return score;
      const correctOrder = [...row.items]
        .sort((left, right) => Number(left.correctOrder) - Number(right.correctOrder))
        .map((item) => String(item.id));
      const pointsForIncorrect = activity.scoreIncorrect ?? 0;
      const rowScore = correctOrder.reduce((total, itemId, index) => (
        total + (String(currentOrder[index]) === itemId ? pointsForCorrect : pointsForIncorrect)
      ), 0);
      return score + rowScore;
    }, 0);
  }

  if (activity?.resultMode === 'algebraTiles' || activity?.tileScoring) {
    return getIdentityAreaTileResults(answers?.tiles, identityVariantId, activity.tileScoring).score;
  }

  const correctAnswers = activity?.terms
    ? activity.terms.map((term) => term.correctAnswers || {})
    : activity?.correctAnswers || {};
  const pointsForCorrect = activity?.scoreCorrect ?? 1;
  const pointsForIncorrect = activity?.scoreIncorrect ?? -0.5;
  const normalize = (value) => String(value ?? '').replace(/\s+/g, '').toLowerCase();

  if (activity?.resultMode === 'identityMatching') {
    return Object.entries(correctAnswers).reduce((score, [itemId, expectedGroupId]) => {
      const groupId = answers?.[itemId];
      if (!groupId) return score;
      return score + (groupId === expectedGroupId ? pointsForCorrect : pointsForIncorrect);
    }, 0);
  }

  if (activity?.resultMode === 'identityClassification') {
    return (activity.items || []).reduce((score, item) => {
      const groupId = answers?.[item.id];
      if (!groupId) return score;
      return score + (groupId === item.correctGroupId ? pointsForCorrect : pointsForIncorrect);
    }, 0);
  }

  const expectedAnswers = Array.isArray(correctAnswers)
    ? correctAnswers.flatMap((term, index) => Object.entries(term).map(([field, value]) => [`part-${index}-${field}`, value]))
    : Object.entries(correctAnswers);

  return expectedAnswers.reduce((score, [key, expected]) => {
    const answer = String(answers?.[key] ?? '').trim();
    if (!answer) return score;
    return score + (normalize(answer) === normalize(expected) ? pointsForCorrect : pointsForIncorrect);
  }, 0);
}

export default function App({ role = 'student' }) {
  const { t: tUi } = useTranslation('interface');
  const labels = activityData.labels || {};
  const resourceTableLabels = labels.resourceTable || {};
  const t = (key, options = {}) => {
    const template = labels[key] || key;
    return String(template).replace(/\{\{(\w+)\}\}/g, (_, name) => (options?.[name] ?? ''));
  };
  const isTeacher = role === 'teacher';
  const sessionLogging = useSessionInputLogger();
  const requestedActivityId = new URLSearchParams(window.location.search).get('activity') || '';
  const initialActivity = ACTIVITY_LIBRARY.find((activity) => activity.id === requestedActivityId) || ACTIVITY_LIBRARY[0];
  const [studentName, setStudentName] = useState(() => readIdentityName('Student'));
  const studentNameRef = useRef(studentName);
  const [selectedActivityId, setSelectedActivityId] = useState(initialActivity.id);
  const [selectedIdentityVariantId, setSelectedIdentityVariantId] = useState(initialActivity.identityOptions?.[0]?.id || '');
  const [selectedEquationSetId, setSelectedEquationSetId] = useState(initialActivity.equationSets?.[0]?.id || '');
  const [selectedExerciseOptionId, setSelectedExerciseOptionId] = useState(initialActivity.exerciseOptions?.[0]?.id || '');
  const [answersByActivity, setAnswersByActivity] = useState({});
  const [students, setStudents] = useState([]);
  const [participants, setParticipants] = useState([]);
  const [isSocketConnected, setIsSocketConnected] = useState(false);
  const [scoreRecords, setScoreRecords] = useState([]);
  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);

  useEffect(() => {
    const syncIdentity = (event) => {
      setStudentName(String(event.detail?.name || readIdentityName('Student')).trim());
    };
    window.addEventListener('strobe:identity-change', syncIdentity);
    window.addEventListener('storage', syncIdentity);
    return () => {
      window.removeEventListener('strobe:identity-change', syncIdentity);
      window.removeEventListener('storage', syncIdentity);
    };
  }, []);

  useEffect(() => {
    studentNameRef.current = studentName;
  }, [studentName]);

  useEffect(() => {
    let cancelled = false;
    const connect = () => {
      if (cancelled) return;
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const socket = new WebSocket(`${protocol}://${window.location.host}/ws/identities-lab`);
      wsRef.current = socket;

      socket.addEventListener('open', () => {
        if (cancelled) return;
        setIsSocketConnected(true);
        socket.send(JSON.stringify({
          type: isTeacher ? 'register_teacher' : 'register_student',
          name: studentNameRef.current
        }));
        socket.send(JSON.stringify({ type: 'request_state' }));
      });

      socket.addEventListener('message', (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (message?.type === 'identities_state' && Array.isArray(message.participants)) {
          setParticipants(message.participants);
          if (!isTeacher && message.lesson && typeof message.lesson === 'object') {
            const nextActivity = ACTIVITY_LIBRARY.find((activity) => activity.id === message.lesson.activityId);
            if (nextActivity) {
              setSelectedActivityId(nextActivity.id);
              const nextVariant = nextActivity.identityOptions?.find((variant) => variant.id === message.lesson.variantId);
              if (nextVariant) setSelectedIdentityVariantId(nextVariant.id);
              else if (nextActivity.identityOptions?.[0]) setSelectedIdentityVariantId(nextActivity.identityOptions[0].id);
              const equationSetId = message.lesson.equationSetId || message.lesson.variantId;
              const nextEquationSet = nextActivity.equationSets?.find((set) => set.id === equationSetId);
              if (nextEquationSet) setSelectedEquationSetId(nextEquationSet.id);
              else if (nextActivity.equationSets?.[0]) setSelectedEquationSetId(nextActivity.equationSets[0].id);
              const nextExerciseOption = nextActivity.exerciseOptions?.find((option) => option.id === message.lesson.exerciseOptionId);
              if (nextExerciseOption) setSelectedExerciseOptionId(nextExerciseOption.id);
              else if (nextActivity.exerciseOptions?.[0]) setSelectedExerciseOptionId(nextActivity.exerciseOptions[0].id);
            }
          }
        }
      });

      socket.addEventListener('close', () => {
        if (cancelled) return;
        setIsSocketConnected(false);
        reconnectTimerRef.current = window.setTimeout(connect, 1000);
      });

      socket.addEventListener('error', () => {
        if (!cancelled) setIsSocketConnected(false);
      });
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      const socket = wsRef.current;
      wsRef.current = null;
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
        socket.close();
      }
    };
  }, [isTeacher]);

  useEffect(() => {
    const socket = wsRef.current;
    if (!isSocketConnected || !socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({
      type: isTeacher ? 'register_teacher' : 'register_student',
      name: studentName
    }));
  }, [isSocketConnected, isTeacher, studentName]);

  useEffect(() => {
    const socket = wsRef.current;
    if (!isTeacher || !isSocketConnected || !socket || socket.readyState !== WebSocket.OPEN) return;
    const activity = ACTIVITY_LIBRARY.find((item) => item.id === selectedActivityId) || ACTIVITY_LIBRARY[0];
    const variant = activity.identityOptions?.find((item) => item.id === selectedIdentityVariantId) || activity.identityOptions?.[0];
    const equationSet = activity.equationSets?.find((item) => item.id === selectedEquationSetId) || activity.equationSets?.[0];
    const exerciseOption = activity.exerciseOptions?.find((item) => item.id === selectedExerciseOptionId) || activity.exerciseOptions?.[0];
    socket.send(JSON.stringify({
      type: 'teacher_lesson',
      lesson: {
        activityId: activity.id,
        variantId: variant?.id || '',
        equationSetId: equationSet?.id || '',
        exerciseOptionId: exerciseOption?.id || ''
      }
    }));
  }, [isSocketConnected, isTeacher, selectedActivityId, selectedIdentityVariantId, selectedEquationSetId, selectedExerciseOptionId]);

  const activeActivity = useMemo(
    () => ACTIVITY_LIBRARY.find((activity) => activity.id === selectedActivityId) || ACTIVITY_LIBRARY[0],
    [selectedActivityId]
  );
  const activeIdentityVariant = activeActivity.identityOptions?.find((variant) => variant.id === selectedIdentityVariantId)
    || activeActivity.identityOptions?.[0];
  const activeEquationSet = activeActivity.equationSets?.find((set) => set.id === selectedEquationSetId)
    || activeActivity.equationSets?.[0];
  const activeExerciseOption = activeActivity.exerciseOptions?.find((option) => option.id === selectedExerciseOptionId)
    || activeActivity.exerciseOptions?.[0];
  const activeClassificationItems = activeActivity.resultMode === 'identityClassification'
    ? (activeEquationSet?.itemIds?.length
      ? activeActivity.items.filter((item) => activeEquationSet.itemIds.includes(item.id))
      : activeActivity.items || [])
    : activeActivity.items || [];

  useEffect(() => {
    if (!activeActivity.identityOptions?.length) return;
    if (activeActivity.identityOptions.some((variant) => variant.id === selectedIdentityVariantId)) return;
    setSelectedIdentityVariantId(activeActivity.identityOptions[0].id);
  }, [activeActivity, selectedIdentityVariantId]);

  useEffect(() => {
    if (!activeActivity.equationSets?.length) return;
    if (activeActivity.equationSets.some((set) => set.id === selectedEquationSetId)) return;
    setSelectedEquationSetId(activeActivity.equationSets[0].id);
  }, [activeActivity, selectedEquationSetId]);

  useEffect(() => {
    if (!activeActivity.exerciseOptions?.length) return;
    if (activeActivity.exerciseOptions.some((option) => option.id === selectedExerciseOptionId)) return;
    setSelectedExerciseOptionId(activeActivity.exerciseOptions[0].id);
  }, [activeActivity, selectedExerciseOptionId]);

  useEffect(() => {
    if (!isTeacher) return undefined;
    let cancelled = false;
    const loadStudents = async () => {
      try {
        const response = await fetch(`/api/session-logs/active/identities-lab/students?activityId=${encodeURIComponent(activeIdentityVariant?.id || '')}`, { cache: 'no-store' });
        const payload = response.ok ? await response.json() : null;
        if (!cancelled) setStudents(Array.isArray(payload?.students) ? payload.students : []);
      } catch {
        if (!cancelled) setStudents([]);
      }
    };
    loadStudents();
    const intervalId = window.setInterval(loadStudents, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [activeIdentityVariant?.id, isTeacher]);

  useEffect(() => {
    if (!isTeacher || !sessionLogging?.scoreVisible) {
      setScoreRecords([]);
      return undefined;
    }
    let cancelled = false;
    const refreshScores = async () => {
      try {
        const response = await fetch('/api/scores');
        if (!response.ok) return;
        const payload = await response.json();
        if (!cancelled) setScoreRecords(Array.isArray(payload.students) ? payload.students : []);
      } catch {
        // Keep the most recently loaded scores if refresh fails.
      }
    };
    refreshScores();
    const intervalId = window.setInterval(refreshScores, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [isTeacher, sessionLogging?.scoreVisible]);

  const activityWidgets = Array.isArray(activeActivity.widgets) ? activeActivity.widgets : [];
  const expressionWidget = activityWidgets.find((widget) => widget.type === 'identity-expression' && widget.region === 'left');
  const equationWidget = activityWidgets.find((widget) => widget.type === 'equation' && widget.region === 'left');
  const centerWidget = activityWidgets.find((widget) => widget.region === 'center');
  const answerPreviewWidget = activityWidgets.find((widget) => widget.type === 'math-preview' && widget.region === 'bottom');
  const isPolynomialActivity = centerWidget?.type === 'identity-polynomial';
  const isGroupingActivity = centerWidget?.type === 'grouping-drag-drop';
  const isPlacementActivity = centerWidget?.type === 'placement-board';
  const isEntryGridActivity = centerWidget?.type === 'input-grid';
  const isAlgebraTilesActivity = centerWidget?.type === 'algebra-tiles';
  const isGeoGebraActivity = centerWidget?.type === 'geogebra';
  const isOrderingBoardActivity = centerWidget?.type === 'ordering-board';
  const activeExercise = activeActivity.exerciseOptions?.length
    ? activeExerciseOption
    : activeActivity.variants
      ? activeIdentityVariant
      : activeActivity;
  const answerActivityKey = activeActivity.exerciseOptions?.length
    ? `${selectedActivityId}:${activeExerciseOption?.id || ''}`
    : activeActivity.variants
      ? `${selectedActivityId}:${activeIdentityVariant?.id || ''}`
      : selectedActivityId;
  const activeAnswers = answersByActivity[answerActivityKey] || { term1: '', term2: '', term3: '' };
  const sortedStudents = useMemo(
    () => {
      const sessionStudentsByName = new Map(students.map((student) => [String(student.name || '').trim().toLocaleLowerCase(), student]));
      return participants
        .filter((student) => student?.isConnected !== false)
        .map((participant) => {
          const sessionStudent = sessionStudentsByName.get(String(participant.name || '').trim().toLocaleLowerCase());
          return {
            ...sessionStudent,
            ...participant,
            activityId: sessionStudent?.activityId || '',
            answers: sessionStudent?.answers || {}
          };
        })
        .sort((left, right) => String(left.name || '').localeCompare(String(right.name || '')));
    },
    [participants, students]
  );

  const leftPanel = equationWidget && activeActivity.exerciseOptions?.length ? (
    <div className="lab-card lab-card--highlight poly-expression-card identities-expression-card">
      <WidgetRenderer widgets={[{
        ...equationWidget,
        position: 'left',
        settings: { ...equationWidget.settings, expression: activeExerciseOption?.expression || '' }
      }]} position="left" />
    </div>
  ) : expressionWidget ? (
    <div className={`${expressionWidget.card ? 'lab-card lab-card--highlight ' : ''}poly-expression-card identities-expression-card`} aria-label={t('identityAriaLabel')}>
        <div className="lab-math-box poly-expression-math">
          <MathFormula formula={`\\(${activeIdentityVariant?.expression || activeExercise.expression}\\)`} />
        </div>
    </div>
  ) : null;

  const updateAnswer = (key, value) => {
    setAnswersByActivity((current) => ({
      ...current,
      [answerActivityKey]: {
        ...(current[answerActivityKey] || { term1: '', term2: '', term3: '' }),
        [key]: value
      }
    }));
  };

  const identityCorrectTerms = Array.isArray(activeExercise?.terms) ? activeExercise.terms : [];
  const identityExpansionPreview = getIdentityExpansionPreview(activeExercise, activeAnswers);
  const identityPolynomialPreview = identityCorrectTerms.map((_, index) => {
    const term = identityCorrectTerms[index];
    const coefficientValue = String(activeAnswers[`part-${index}-coefficient`] ?? '').trim();
    const coefficient = coefficientValue === '' ? null : Number(coefficientValue);

    const variables = term.variables.map((variable) => {
      const exponentValue = String(activeAnswers[`part-${index}-degree${variable.key.toUpperCase()}`] ?? '').trim();
      if (exponentValue === '') return `${variable.symbol}^{\\square}`;
      const exponent = Number(exponentValue);
      if (!Number.isFinite(exponent)) return `${variable.symbol}^{\\square}`;
      return exponent === 0 ? '' : `${variable.symbol}${exponent === 1 ? '' : `^{${exponent}}`}`;
    }).join('');
    const hasValidCoefficient = coefficient !== null && Number.isFinite(coefficient);
    const absoluteCoefficient = hasValidCoefficient ? Math.abs(coefficient) : null;
    const coefficientText = !hasValidCoefficient
      ? (coefficientValue || '\\square')
      : variables && absoluteCoefficient === 1
        ? ''
        : String(absoluteCoefficient);
    const body = hasValidCoefficient && coefficient === 0 ? '0' : `${coefficientText}${variables}` || '0';
    return { coefficient, body };
  });
  const identityPolynomialText = identityPolynomialPreview.reduce((result, term, index) => {
    if (index === 0) return term.coefficient < 0 ? `-${term.body}` : term.body;
    return `${result} ${term.coefficient < 0 ? '-' : '+'} ${term.body}`;
  }, '');
  const normalizeInputAnswer = (value) => String(value ?? '').replace(/\s+/g, '').toLowerCase();
  const getInputFeedback = (fieldId, value) => {
    if (!sessionLogging?.feedbackEnabled || String(value ?? '').trim() === '') return null;
    const match = String(fieldId).match(/^part-(\d+)-(.+)$/);
    const expected = match
      ? identityCorrectTerms[Number(match[1])]?.correctAnswers?.[match[2]]
      : activeExercise?.correctAnswers?.[fieldId];
    if (expected === undefined) return null;
    return normalizeInputAnswer(value) === normalizeInputAnswer(expected) ? 'correct' : 'incorrect';
  };

  const centerContent = (
    <>
      {isPolynomialActivity ? (
        <div className="poly-template-answer-panel">
          <p className="identities-note">{t('completeRightSide')}</p>
          <InputGrid
            activity={`identities:${answerActivityKey}`}
            columns={3}
            className="lab-input-grid identities-polynomial-answer-grid"
            customLayout
            labelClassName="activity-input-grid__label"
            fields={identityCorrectTerms.flatMap((term, index) => ([
              (() => {
                const termPattern = `\\square ${term.variables.map((variable) => `${variable.symbol}^{\\square}`).join(' ')}`;
                return {
                  id: `part-${index}-coefficient`,
                  label: <>{activityData.labels.coefficientOfTerm} <MathFormula formula={`\\(${termPattern}\\)`} /></>,
                  ariaLabel: `${activityData.labels.coefficientOfTerm} ${term.variables.map((variable) => variable.label).join('')}`,
                  value: activeAnswers[`part-${index}-coefficient`] || '',
                  feedback: getInputFeedback(`part-${index}-coefficient`, activeAnswers[`part-${index}-coefficient`]),
                  onChange: (value) => updateAnswer(`part-${index}-coefficient`, value)
                };
              })(),
              ...term.variables.map((variable) => {
                const key = `part-${index}-degree${variable.key.toUpperCase()}`;
                const termPattern = `\\square ${term.variables.map((symbol) => `${symbol.symbol}^{\\square}`).join(' ')}`;
                return {
                  id: key,
                  label: <>{activityData.labels.exponentOf} <MathFormula formula={`\\(${variable.symbol}\\)`} /> {activityData.labels.inTerm} <MathFormula formula={`\\(${termPattern}\\)`} /></>,
                  ariaLabel: `${activityData.labels.exponentOf} ${variable.label} ${activityData.labels.inTerm} ${term.variables.map((symbol) => symbol.label).join('')}`,
                  value: activeAnswers[key] || '',
                  feedback: getInputFeedback(key, activeAnswers[key]),
                  onChange: (value) => updateAnswer(key, value)
                };
              })
            ]))}
          />
          {answerPreviewWidget ? <WidgetRenderer widgets={[{ ...answerPreviewWidget, position: 'bottom', settings: { ...answerPreviewWidget.settings, formula: identityPolynomialText } }]} position="bottom" /> : <div className="lab-preview poly-preview-panel">
            <p className="lab-mini-label poly-mini-label">{t('answer')}</p>
            <div className="lab-math-box lab-math-box--compact poly-expression-math poly-expression-math--small"><MathFormula formula={`\\(${identityPolynomialText}\\)`} /></div>
          </div>}
        </div>
      ) : isEntryGridActivity ? (
        <div className="poly-template-answer-panel identities-expansion-answer-panel">
          <p className="identities-note">{activeActivity.instructions}</p>
          <InputGrid
            activity={`identities:${answerActivityKey}`}
            columns={centerWidget.columns || 3}
            className="lab-input-grid identities-expansion-answer-grid"
            labelClassName="activity-input-grid__label"
            fields={(activeExercise?.inputFields || []).map((field) => ({
              id: field.id,
              label: field.label,
              ariaLabel: field.ariaLabel || field.label,
              value: activeAnswers[field.id] ?? '',
              feedback: getInputFeedback(field.id, activeAnswers[field.id]),
              onChange: (value) => updateAnswer(field.id, value)
            }))}
          />
          {answerPreviewWidget ? (
            <WidgetRenderer widgets={[{
              ...answerPreviewWidget,
              position: 'bottom',
              settings: { ...answerPreviewWidget.settings, formula: identityExpansionPreview }
            }]} position="bottom" />
          ) : null}
        </div>
      ) : isAlgebraTilesActivity ? (
        <div className="identities-area-tiles-panel">
          <AlgebraTiles
            activity={`identities:${answerActivityKey}`}
            mode={centerWidget.mode || centerWidget.layout}
            variables={centerWidget.variables}
            tileScoring={activeActivity.tileScoring}
            regionFeedback={getIdentityAreaTileResults(
              activeAnswers.tiles || [],
              activeIdentityVariant?.id,
              activeActivity.tileScoring
            ).correct}
            tiles={activeAnswers.tiles || []}
            onTilesChange={(tiles) => updateAnswer('tiles', tiles)}
            showSelectionHint={false}
          />
        </div>
      ) : isGeoGebraActivity ? (
        <div className="identities-geogebra-panel">
          <CollaborativeGeoGebra
            roomId={centerWidget.roomId}
            sessionApp="identities-lab"
            editable={isTeacher || Boolean(sessionLogging?.activeSessionId)}
            showStatus={false}
            showToolBar={false}
            showAlgebraView={false}
            showAlgebraInput={false}
            showMenuBar={false}
            showResetIcon={false}
            showZoomButtons={false}
            showFullscreenButton={false}
            showSuggestionButtons={false}
            initialCommands={centerWidget.initialCommands}
            fixedObjectNames={centerWidget.fixedObjectNames}
          />
        </div>
      ) : isOrderingBoardActivity ? (
        <OrderingBoard
          key={selectedActivityId}
          rows={activeActivity.rows || []}
          orderings={activeAnswers.orderings || {}}
          separator={centerWidget.separator || ''}
          onChange={(orderings) => updateAnswer('orderings', orderings)}
          activity={`identities:${selectedActivityId}`}
          feedbackEnabled={sessionLogging?.feedbackEnabled}
        />
      ) : isPlacementActivity ? (
        <div className={`identities-matching-panel${activeActivity.resultMode === 'identityClassification' ? ' identities-classification-panel' : ''}`}>
          <PlacementBoard
            activity={`identities:${selectedActivityId}`}
            items={activeClassificationItems}
            groups={activeActivity.groups || []}
            placements={activeAnswers}
            onChange={(placements) => {
              setAnswersByActivity((current) => ({ ...current, [answerActivityKey]: placements }));
            }}
            bankLabel={activeActivity.bankLabel}
          />
        </div>
      ) : (
        <div className="identities-matching-panel">
          <p className="identities-note">{centerWidget.instruction || t('matchingInstruction')}</p>
          <GroupingDragDrop
            activity={`identities:${selectedActivityId}`}
            items={activeActivity.items.map((item) => ({
              id: item.id,
              content: <MathFormula formula={`\\(${item.formula}\\)`} />
            }))}
            groups={activeActivity.groups.map((group) => ({
              id: group.id,
              title: <MathFormula formula={`\\(${group.formula}\\)`} />
            }))}
            placements={activeAnswers}
            onChange={(placements) => {
              setAnswersByActivity((current) => ({ ...current, [answerActivityKey]: placements }));
            }}
            bankLabel={centerWidget.bankLabel}
          />
        </div>
      )}
    </>
  );
  const centerPanel = centerWidget?.card
    ? <div className="lab-card lab-card--panel poly-team-card identities-team-card">{centerContent}</div>
    : centerContent;
  const scoreActivity = activeActivity.resultMode === 'identityClassification'
    ? { ...activeActivity, items: activeClassificationItems }
    : isGroupingActivity || isOrderingBoardActivity
      ? activeActivity
      : activeExercise;
  const orderingTableRows = isOrderingBoardActivity ? activeActivity.rows || [] : [];
  const orderingTableColumns = [
    ...orderingTableRows.map((row) => ({
    key: `ordering-row-${row.id}`,
    label: '',
    isAnswer: false,
    hasResponse: (student) => Boolean(getStudentOrdering(student, row.id)),
    render: (student, _index, { feedbackEnabled = false, answersVisible = true } = {}) => {
      const savedOrder = getStudentOrdering(student, row.id);
      if (!savedOrder) return '—';
      const itemsById = new Map((row.items || []).map((item) => [String(item.id), item]));
      const placedItems = savedOrder.map(String).map((id) => itemsById.get(id)).filter(Boolean);
      if (!answersVisible && !feedbackEnabled) return '●';
      return (
        <div className="identities-ordering-table-items">
          {placedItems.map((item, position) => {
            const isCorrect = Number(item.correctOrder) === position + 1;
            return (
              <span className="identities-ordering-table-item" key={item.id}>
                {answersVisible ? <span>{item.content ?? item.label ?? item.id}</span> : null}
                {answersVisible ? <small>{position + 1}</small> : null}
                {feedbackEnabled ? (
                  <strong className={isCorrect ? 'is-correct' : 'is-incorrect'} aria-label={isCorrect ? 'Correct position' : 'Incorrect position'}>
                    {isCorrect ? '\u2713' : '\u2717'}
                  </strong>
                ) : null}
              </span>
            );
          })}
        </div>
      );
    }
    })),
    ...(isOrderingBoardActivity && sessionLogging?.scoreVisible ? [{
      key: 'score',
      label: tUi('score'),
      render: (student) => computeActivityScore(activeActivity, getActivityAnswers(student))
    }] : [])
  ];

  return (
    <>
      <HeroTitle
        title={`${activityData.workshop.title} - ${activeActivity.code} ${activeActivity.title}`}
        subtitle={activeActivity.exerciseOptions?.length ? '' : getIdentityPromptLabel(activeIdentityVariant)}
      />

      <section className="common-zone lab-zone">
        <FullScreenButton />
        <TheoryButton
          theory={activeActivity.theory}
          instructions={activeActivity.instructions || activeActivity.objective}
        />
       

        <SharedCommonZoneLayout
          className={`linear-neural-zone identities-neural-zone${isPolynomialActivity || isEntryGridActivity || isGroupingActivity || isPlacementActivity || isAlgebraTilesActivity || isGeoGebraActivity ? ' identities-answer-activity-zone' : ''}${isAlgebraTilesActivity || isGeoGebraActivity ? ' identities-area-activity-zone' : ''}${activeActivity.resultMode === 'identityClassification' ? ' identities-classification-zone' : ''}`}
          leftPanel={leftPanel}
          centerPanel={centerPanel}
          rightPanel={null}
        />
      </section>

      {isTeacher ? (
        <>
          <ActivitiesAccordion
            options={ACTIVITY_LIBRARY.map((activity) => ({
              value: activity.id,
              label: `${activity.code} ${activity.title}`
            }))}
            value={selectedActivityId}
            onChange={(nextId) => {
              setSelectedActivityId(nextId);
            }}
          />


          <GroupsAccordion
            participants={sortedStudents}
            headerGroups={isOrderingBoardActivity ? orderingTableRows.map((row) => ({ label: row.title || row.id, colSpan: 1 })) : []}
            columns={isOrderingBoardActivity
              ? orderingTableColumns
              : activeActivity.resultMode === 'identityClassification'
              ? [
                ...activeClassificationItems.map((item) => ({
                  key: item.id,
                  label: <MathFormula formula={`\\(${item.content}\\)`} />,
                  hasResponse: (student) => {
                    const activityAnswers = student.answers?.[student.activityId]
                      || student.answers?.[String(student.activityId || '').split(':').pop()]
                      || {};
                    return Boolean(activityAnswers[item.id]);
                  },
                  isCorrect: (student) => {
                    const activityAnswers = student.answers?.[student.activityId]
                      || student.answers?.[String(student.activityId || '').split(':').pop()]
                      || {};
                    return activityAnswers[item.id] === item.correctGroupId;
                  },
                  render: (student) => {
                    const activityAnswers = student.answers?.[student.activityId]
                      || student.answers?.[String(student.activityId || '').split(':').pop()]
                      || {};
                    const groupId = activityAnswers[item.id];
                    return activeActivity.groups?.find((group) => group.id === groupId)?.title || '—';
                  }
                })),
                ...(sessionLogging?.scoreVisible ? [{
                  key: 'score',
                  label: tUi('score'),
                  render: (student) => {
                    const activityAnswers = student.answers?.[student.activityId]
                      || student.answers?.[String(student.activityId || '').split(':').pop()]
                      || {};
                    return computeActivityScore(
                      { ...activeActivity, items: activeClassificationItems },
                      activityAnswers
                    );
                  }
                }] : [])
              ]
              : activeActivity.resultMode === 'identityExpansion'
                ? [
                  ...(activeExerciseOption?.inputFields || []).map((field) => ({
                    key: field.id,
                    label: field.label,
                    hasResponse: (student) => String(getActivityAnswers(student)[field.id] ?? '').trim() !== '',
                    isCorrect: (student) => normalizeInputAnswer(getActivityAnswers(student)[field.id])
                      === normalizeInputAnswer(activeExerciseOption?.correctAnswers?.[field.id]),
                    render: (student) => getActivityAnswers(student)[field.id] || '—'
                  })),
                  ...(sessionLogging?.scoreVisible ? [{
                    key: 'score',
                    label: tUi('score'),
                    render: (student) => computeActivityScore(
                      activeExerciseOption,
                      getActivityAnswers(student)
                    )
                  }] : [])
                ]
              : activeActivity.resultMode === 'algebraTiles'
                ? [
                  ...[
                    ['top', 'Πάνω'],
                    ['left', 'Αριστερά'],
                    ['center', 'Κέντρο']
                  ].map(([region, label]) => ({
                    key: region,
                    label,
                    hasResponse: (student) => hasAreaTileInRegion(getActivityAnswers(student).tiles, region),
                    isCorrect: (student) => {
                      const tiles = getActivityAnswers(student).tiles;
                      return getIdentityAreaTileResults(tiles, activeIdentityVariant?.id, activeActivity.tileScoring).correct[region];
                    },
                    render: (student) => {
                      const tiles = getActivityAnswers(student).tiles;
                      return (
                        <div className="identities-area-result-cell">
                          <MathFormula formula={`\\(${getAreaTileExpression(tiles, region)}\\)`} />
                        </div>
                      );
                    }
                  })),
                  ...(sessionLogging?.scoreVisible ? [{
                    key: 'score',
                    label: tUi('score'),
                    render: (student) => getIdentityAreaTileResults(
                      getActivityAnswers(student).tiles,
                      activeIdentityVariant?.id,
                      activeActivity.tileScoring
                    ).score
                  }] : [])
                ]
              : [
              { key: 'activity', label: 'Δραστηριότητα', isAnswer: false, render: (student) => {
                const activityId = String(student.activityId || '').split(':').pop();
                const activity = ACTIVITY_LIBRARY.find((item) => item.id === activityId);
                return activity ? `${activity.code} ${activity.title}` : '—';
              } },
              { key: 'term1', label: 'Όρος 1', render: (student) => student.answers?.[student.activityId]?.term1 || '—' },
              { key: 'term2', label: 'Όρος 2', render: (student) => student.answers?.[student.activityId]?.term2 || '—' },
              { key: 'term3', label: 'Όρος 3', render: (student) => student.answers?.[student.activityId]?.term3 || '—' },
              { key: 'a', label: resourceTableLabels.variableA || 'a', render: (student) => student.answers?.[student.activityId]?.a || resourceTableLabels.emptyValue || '—' },
              { key: 'b', label: resourceTableLabels.variableB || 'b', render: (student) => student.answers?.[student.activityId]?.b || resourceTableLabels.emptyValue || '—' },
              ...(isAlgebraTilesActivity ? [{
                key: 'tiles',
                label: resourceTableLabels.tilesColumn || t('activities'),
                render: (student) => {
                  const tiles = student.answers?.[student.activityId]?.tiles || [];
                  const tableLabels = resourceTableLabels;
                  const show = (subset) => subset.map((tile) => `${tile.sign < 0 ? tableLabels.negativeSign : tableLabels.positiveSign}${tile.type}`).join(' ') || tableLabels.emptyValue;
                  const mode = centerWidget.mode || (centerWidget.layout === 't-chart' ? 'area' : centerWidget.layout);
                  if (mode === 'equation') return `${tableLabels.leftRegion}: ${show(tiles.filter((tile) => tile.side !== 'right'))}${tableLabels.regionSeparator}${tableLabels.rightRegion}: ${show(tiles.filter((tile) => tile.side === 'right'))}`;
                  if (mode === 'area') return `${tableLabels.topRegion}: ${show(tiles.filter((tile) => (tile.y || 0) < 4 && (tile.x || 0) >= 6))}${tableLabels.regionSeparator}${tableLabels.leftRegion}: ${show(tiles.filter((tile) => (tile.y || 0) >= 4 && (tile.x || 0) < 6))}${tableLabels.regionSeparator}${tableLabels.centerRegion}: ${show(tiles.filter((tile) => (tile.y || 0) >= 4 && (tile.x || 0) >= 6))}`;
                  return show(tiles);
                }
              }] : []),
              ...(sessionLogging?.scoreVisible ? [{
                key: 'score',
                label: tUi('score'),
                render: (student) => {
                  const studentNameKey = String(student.name || '').trim().toLocaleLowerCase();
                  const scoreRecord = scoreRecords.find((record) => String(record.name || '').trim().toLocaleLowerCase() === studentNameKey);
                  const score = scoreRecord?.activities?.[`identities:${student.activityId}`];
                  return Number.isFinite(Number(score)) ? Number(Number(score).toFixed(2)) : '—';
                }
              }] : [])
            ]}
            emptyMessage={t('noStudents')}
          />

        </>
      ) : null}
      <GroupsAccordion
        role={role}
        studentName={studentName}
        activity={`identities:${answerActivityKey}`}
        currentScore={computeActivityScore(scoreActivity, activeAnswers, activeIdentityVariant?.id)}
      />
      {isTeacher && activeActivity.identityOptions?.length ? (
        <ActivitiesAccordion
          title="Ταυτότητες"
          label="Επίλεξε ταυτότητα"
          options={activeActivity.identityOptions.map((variant) => ({ value: variant.id, label: getIdentityPromptLabel(variant) }))}
          value={activeIdentityVariant?.id || ''}
          onChange={setSelectedIdentityVariantId}
        />
      ) : null}
      {isTeacher && activeActivity.equationSets?.length ? (
        <ActivitiesAccordion
          title="Ισότητες"
          label="Επίλεξε σειρά ισοτήτων"
          options={activeActivity.equationSets.map((set) => ({ value: set.id, label: set.label }))}
          value={activeEquationSet?.id || ''}
          onChange={setSelectedEquationSetId}
        />
      ) : null}
      {isTeacher && activeActivity.exerciseOptions?.length ? (
        <ActivitiesAccordion
          title="Αναπτύγματα"
          label="Επίλεξε ανάπτυγμα προς επίλυση"
          options={activeActivity.exerciseOptions.map((option) => ({ value: option.id, label: option.label }))}
          value={activeExerciseOption?.id || ''}
          onChange={setSelectedExerciseOptionId}
        />
      ) : null}
    </>
  );
}

