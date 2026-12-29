import React, { useEffect, useRef, useState } from 'react';
import '../../shared/i18n';
import {
  ActivitiesAccordion, DataAccordion, AlgebraTiles, InputGrid, PlacementBoard, FullScreenButton, TheoryButton, HeroTitle,
  SharedCommonZoneLayout, GroupsAccordion, readIdentityName
} from '../../shared/components';
import WidgetRenderer from '../../shared/components/widgets/WidgetRenderer';
import storedActivityData from './data/activities.json';
const standaloneActivityDocuments = Object.values(import.meta.glob('./data/activities/*.json', { eager: true, import: 'default' }));
import { resolveWorkshopDocument } from '../../shared/components/activities/activityDocument';
import { getAlgebraTileRegionScore } from '../../shared/components/resources/algebraTileScoring';
import './App.css';

const activityData = resolveWorkshopDocument(storedActivityData, standaloneActivityDocuments);
const EMPTY_TILES = [];
function scoreQuestionRegions(tiles, question, tileWidget) {
  const factors = Array.isArray(question?.factors) ? question.factors : [];
  const configuredScoring = tileWidget?.settings?.tileScoring || {};
  const distinctFactors = factors.length > 1 && (
    factors[0][0] !== factors[1][0] || factors[0][1] !== factors[1][1]
  );
  return getAlgebraTileRegionScore(tiles, tileWidget.mode || tileWidget.layout || 'area', {
    ...configuredScoring,
    distinctGroups: distinctFactors ? [['top', 'left']] : [],
    regions: getQuestionRegionExpectations(question)
  });
}

function getQuestionRegionExpectations(question) {
  const factors = Array.isArray(question?.factors) ? question.factors : [];
  return {
    top: factors.map(([x, y]) => ({ x, y })),
    left: factors.map(([x, y]) => ({ x, y })),
    center: question?.terms || {}
  };
}

function getTilesInAreaRegion(tiles, region) {
  return (Array.isArray(tiles) ? tiles : []).filter((tile) => {
    if (region === 'top') return (tile.y || 0) < 4 && (tile.x || 0) >= 6;
    if (region === 'left') return (tile.y || 0) >= 4 && (tile.x || 0) < 6;
    return (tile.y || 0) >= 4 && (tile.x || 0) >= 6;
  });
}

function getAreaRegionCorrectness(tiles, region, question, tileWidget) {
  const expected = getQuestionRegionExpectations(question)[region];
  if (!expected) return false;
  const result = getAlgebraTileRegionScore(tiles, tileWidget.mode || tileWidget.layout || 'area', {
    pointsPerRegion: 1,
    regions: { [region]: expected }
  });
  return result.score === result.maxScore;
}

function formatFactorTerm(coefficient, alphaPower, betaPower) {
  if (!coefficient) return { sign: '', value: '' };
  const variables = [
    ['\\alpha', alphaPower],
    ['\\beta', betaPower]
  ].map(([symbol, power]) => (
    power === 0 ? '' : power === 1 ? symbol : `${symbol}^{${power}}`
  )).join('');
  const absoluteCoefficient = Math.abs(coefficient);
  const coefficientText = absoluteCoefficient === 1 && variables ? '' : String(absoluteCoefficient);
  return {
    sign: coefficient < 0 ? '-' : '+',
    value: `${coefficientText}${variables}` || '1'
  };
}

function formatQuotient(terms, divisor) {
  const formattedTerms = terms.map((term) => {
    const quotient = Number(term.coefficient) / divisor;
    const alphaPower = Number(term.alphaPower);
    const betaPower = Number(term.betaPower);
    const numeratorVariables = [];
    const denominatorVariables = [];
    [['\\alpha', alphaPower], ['\\beta', betaPower]].forEach(([symbol, power]) => {
      if (power > 0) numeratorVariables.push(power === 1 ? symbol : `${symbol}^{${power}}`);
      if (power < 0) denominatorVariables.push(power === -1 ? symbol : `${symbol}^{${Math.abs(power)}}`);
    });
    let coefficientNumerator = Math.abs(Number(term.coefficient));
    let coefficientDenominator = Math.abs(divisor);
    const absoluteQuotient = Math.abs(quotient);
    if (Number.isInteger(absoluteQuotient)) {
      coefficientNumerator = absoluteQuotient;
      coefficientDenominator = 1;
    }
    const numeratorVariablesText = numeratorVariables.join('');
    const denominatorVariablesText = denominatorVariables.join('');
    const numeratorText = `${coefficientNumerator === 1 && numeratorVariablesText ? '' : coefficientNumerator}${numeratorVariablesText}` || '1';
    const denominatorText = `${coefficientDenominator === 1 ? '' : coefficientDenominator}${denominatorVariablesText}`;
    const value = denominatorText ? `\\frac{${numeratorText}}{${denominatorText}}` : numeratorText;
    return {
      sign: quotient < 0 ? '-' : '+',
      value
    };
  }).filter((_term, index) => Number(terms[index]?.coefficient) !== 0);

  return formattedTerms.reduce((result, term, index) => {
    if (index === 0) return term.sign === '-' ? `-${term.value}` : term.value;
    return `${result} ${term.sign} ${term.value}`;
  }, '');
}

function getCommonFactorPreview(polynomial, answers) {
  const numberText = String(answers.numberFactor ?? '').trim();
  const alphaPowerText = String(answers.alphaPower ?? '').trim();
  const betaPowerText = String(answers.betaPower ?? '').trim();
  if (!polynomial || (!numberText && !alphaPowerText && !betaPowerText)) return '';

  const numberFactor = numberText ? Number(numberText) : 1;
  const alphaPower = alphaPowerText ? Number(alphaPowerText) : 0;
  const betaPower = betaPowerText ? Number(betaPowerText) : 0;
  if (!Number.isFinite(numberFactor) || numberFactor === 0 || !Number.isInteger(alphaPower) || !Number.isInteger(betaPower)) return '';

  const factor = formatFactorTerm(numberFactor, alphaPower, betaPower);
  const signedFactor = factor.sign === '-' ? `-${factor.value}` : factor.value;
  const quotientTerms = (polynomial?.terms || []).map((term) => ({
    coefficient: term.coefficient,
    alphaPower: Number(term.alphaPower) - alphaPower,
    betaPower: Number(term.betaPower) - betaPower
  }));
  return `${signedFactor}\\left(${formatQuotient(quotientTerms, numberFactor)}\\right)`;
}

function getCommonFactorTarget(polynomial) {
  const terms = Array.isArray(polynomial?.terms) ? polynomial.terms : [];
  if (!terms.length) return null;
  const greatestCommonDivisor = (first, second) => {
    let a = Math.abs(Number(first) || 0);
    let b = Math.abs(Number(second) || 0);
    while (b) [a, b] = [b, a % b];
    return a;
  };
  return terms.reduce((target, term, index) => ({
    numberFactor: index === 0
      ? Math.abs(Number(term.coefficient) || 0)
      : greatestCommonDivisor(target.numberFactor, term.coefficient),
    alphaPower: Math.min(target.alphaPower, Number(term.alphaPower) || 0),
    betaPower: Math.min(target.betaPower, Number(term.betaPower) || 0)
  }), {
    numberFactor: 0,
    alphaPower: Infinity,
    betaPower: Infinity
  });
}

function isCommonFactorAnswerCorrect(value, fieldId, target) {
  if (!target || String(value ?? '').trim() === '') return false;
  const answer = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(answer)) return false;
  return answer === target[fieldId];
}

function getParticipantActivityAnswers(participant, activityId) {
  return participant?.answers?.[String(activityId)]
    || participant?.answers?.[`factorization:${activityId}`]
    || participant?.answers?.[participant?.activityId]
    || {};
}

export default function App({ role = 'student' }) {
  const labels = activityData.labels || {};
  const t = (key) => labels[key] || key;
  const isTeacher = role === 'teacher';
  const [selectedActivityId, setSelectedActivityId] = useState(activityData.activities[0].id);
  const activity = activityData.activities.find((item) => item.id === selectedActivityId) || activityData.activities[0];
  const questions = activity.questions || [];
  const [selectedQuestionSetId, setSelectedQuestionSetId] = useState(
    activityData.activities.find((item) => item.id === '4')?.questionSets?.[0]?.id || ''
  );
  const [selectedPolynomialId, setSelectedPolynomialId] = useState(
    activityData.activities.find((item) => item.id === '2')?.polynomials?.[0]?.id || ''
  );
  const questionSets = Array.isArray(activity.questionSets) ? activity.questionSets : [];
  const selectedQuestionSet = questionSets.find((item) => item.id === selectedQuestionSetId) || questionSets[0];
  const polynomials = Array.isArray(activity.polynomials) ? activity.polynomials : [];
  const selectedPolynomial = polynomials.find((item) => item.id === selectedPolynomialId) || polynomials[0];
  const tileWidget = activity.widgets.find((widget) => widget.type === 'algebra-tiles');
  const initialTiles = Array.isArray(activity.initialTiles) ? activity.initialTiles : EMPTY_TILES;
  const isInputGridActivity = activity.mode === 'input-grid';
  const isPlacementActivity = activity.mode === 'placement-board';
  const isCommonFactorActivity = activity.inputGridMode === 'common-factor';
  const inputGridWidget = activity.widgets.find((widget) => widget.type === 'input-grid' && widget.region === 'center');
  const equationWidget = activity.widgets.find((widget) => widget.type === 'equation' && widget.region === 'left');
  const previewWidget = activity.widgets.find((widget) => widget.type === 'math-preview' && widget.region === 'bottom');
  const inputGroups = Array.isArray(selectedQuestionSet?.inputGroups)
    ? selectedQuestionSet.inputGroups
    : Array.isArray(activity.inputGroups) ? activity.inputGroups : [];
  const inputFields = Array.isArray(activity.inputFields) ? activity.inputFields : [];
  const [studentName, setStudentName] = useState(() => readIdentityName('Student'));
  const [selectedQuestionId, setSelectedQuestionId] = useState(questions[0]?.id || '');
  const [tiles, setTiles] = useState([]);
  const [placements, setPlacements] = useState({});
  const [inputAnswers, setInputAnswers] = useState({});
  const [participants, setParticipants] = useState([]);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const lessonQuestionRef = useRef('');
  const activeActivityRef = useRef(selectedActivityId);
  const questionSetRef = useRef(selectedQuestionSetId);
  const polynomialRef = useRef(selectedPolynomialId);
  const selectedQuestion = questions.find((item) => item.id === selectedQuestionId) || questions[0];
  const tileScore = isInputGridActivity || isPlacementActivity || activity.id === '5'
    ? { score: 0, maxScore: 0 }
    : scoreQuestionRegions(tiles, selectedQuestion, tileWidget);
  const isCorrect = tileScore.maxScore > 0 && tileScore.score === tileScore.maxScore;
  const isPlacementCorrect = isPlacementActivity
    && Array.isArray(activity.items)
    && activity.items.length > 0
    && activity.items.every((item) => placements[item.id] === item.correctGroupId);
  const commonFactorPreview = getCommonFactorPreview(selectedPolynomial, inputAnswers);

  useEffect(() => {
    const syncIdentity = (event) => setStudentName(String(event.detail?.name || readIdentityName('Student')).trim());
    window.addEventListener('strobe:identity-change', syncIdentity);
    window.addEventListener('storage', syncIdentity);
    return () => {
      window.removeEventListener('strobe:identity-change', syncIdentity);
      window.removeEventListener('storage', syncIdentity);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const connect = () => {
      if (cancelled) return;
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const socket = new WebSocket(`${protocol}://${window.location.host}/ws/factorization-lab`);
      socketRef.current = socket;
      socket.addEventListener('open', () => {
        if (cancelled) return;
        setConnected(true);
        socket.send(JSON.stringify({ type: isTeacher ? 'register_teacher' : 'register_student', name: isTeacher ? 'Teacher' : studentName }));
        socket.send(JSON.stringify({ type: 'request_state' }));
        if (isTeacher) socket.send(JSON.stringify({ type: 'teacher_lesson', activityId: selectedActivityId, questionId: selectedQuestionId, questionSetId: selectedQuestionSetId, polynomialId: selectedPolynomialId, tiles: [] }));
      });
      socket.addEventListener('message', (event) => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message?.type !== 'factorization_state') return;
        if (Array.isArray(message.participants)) setParticipants(message.participants);
        if (message.activityId && !isTeacher) {
          if (activeActivityRef.current !== message.activityId) {
            setInputAnswers({});
            setPlacements({});
          }
          activeActivityRef.current = message.activityId;
          setSelectedActivityId(message.activityId);
        }
        if (message.questionSetId && !isTeacher) {
          if (questionSetRef.current !== message.questionSetId) setInputAnswers({});
          questionSetRef.current = message.questionSetId;
          setSelectedQuestionSetId(message.questionSetId);
        }
        if (message.polynomialId && !isTeacher) {
          if (polynomialRef.current !== message.polynomialId) setInputAnswers({});
          polynomialRef.current = message.polynomialId;
          setSelectedPolynomialId(message.polynomialId);
        }
        if (message.questionId && !isTeacher) setSelectedQuestionId(message.questionId);
        if (Array.isArray(message.tiles) && message.questionId !== lessonQuestionRef.current) {
          lessonQuestionRef.current = message.questionId || '';
          const ownTiles = message.participants?.find((participant) => participant.name?.trim().toLowerCase() === studentName.trim().toLowerCase())?.tiles;
          setTiles(isTeacher || !Array.isArray(ownTiles) ? message.tiles : ownTiles);
        } else if (!isTeacher && Array.isArray(message.participants)) {
          const ownTiles = message.participants.find((participant) => participant.name?.trim().toLowerCase() === studentName.trim().toLowerCase())?.tiles;
          if (Array.isArray(ownTiles)) setTiles(ownTiles);
        }
      });
      socket.addEventListener('close', () => {
        if (cancelled) return;
        setConnected(false);
        reconnectTimerRef.current = window.setTimeout(connect, 1000);
      });
      socket.addEventListener('error', () => { if (!cancelled) setConnected(false); });
    };
    connect();
    return () => {
      cancelled = true;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      const socket = socketRef.current;
      socketRef.current = null;
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) socket.close();
    };
  }, [isTeacher, studentName]);

  useEffect(() => {
    if (!isTeacher || !connected) return;
    socketRef.current?.send(JSON.stringify({ type: 'teacher_lesson', activityId: selectedActivityId, questionId: selectedQuestion?.id, questionSetId: selectedQuestionSetId, polynomialId: selectedPolynomialId, tiles: initialTiles }));
    setTiles(initialTiles);
  }, [connected, initialTiles, isTeacher, selectedActivityId, selectedQuestion?.id, selectedQuestionSetId, selectedPolynomialId]);

  const selectActivity = (id) => {
    const nextActivity = activityData.activities.find((item) => item.id === id);
    setSelectedActivityId(id);
    setSelectedQuestionId(nextActivity?.questions?.[0]?.id || '');
    setInputAnswers({});
    setPlacements({});
    setTiles(Array.isArray(nextActivity?.initialTiles) ? nextActivity.initialTiles : []);
  };
  const selectQuestion = (id) => setSelectedQuestionId(id);
  const selectQuestionSet = (id) => {
    setSelectedQuestionSetId(id);
    setInputAnswers({});
  };
  const selectPolynomial = (id) => {
    setSelectedPolynomialId(id);
    setInputAnswers({});
  };
  const updateInput = (fieldId, value) => setInputAnswers((current) => ({ ...current, [fieldId]: value }));
  const updateTiles = (nextTiles) => {
    setTiles(nextTiles);
    if (!isTeacher && socketRef.current?.readyState === WebSocket.OPEN) {
      const nextScore = activity.id === '1'
        ? scoreQuestionRegions(nextTiles, selectedQuestion, tileWidget)
        : { score: 0, maxScore: 0 };
      socketRef.current.send(JSON.stringify({ type: 'tiles_update', tiles: nextTiles, isCorrect: nextScore.score === nextScore.maxScore }));
    }
  };
  const theoryInstructions = [...new Set([
    activity.instructions,
    activity.objective,
    ...(activity.id === '1' ? [t('instruction'), t('selectionHint')] : [])
  ].filter(Boolean))].join('\n\n');

  return (
    <>
      <HeroTitle title={`${activityData.workshop.title} - ${activity.code} ${activity.title}`} />
      <section className="common-zone lab-zone">
        <FullScreenButton />
        <TheoryButton theory={activity.theory} instructions={theoryInstructions} />
        <SharedCommonZoneLayout className={`poly-neural-zone factorization-common-zone${isInputGridActivity ? ' factorization-common-zone--grid' : ''}`} leftPanel={isInputGridActivity && equationWidget ? (
          <div className="lab-card lab-card--highlight poly-expression-card factorization-equation-panel">
            <WidgetRenderer widgets={[{
              ...equationWidget,
              position: 'left',
              settings: {
                ...equationWidget.settings,
                expression: isCommonFactorActivity ? selectedPolynomial?.expression || '' : equationWidget.settings?.expression
              }
            }]} position="left" />
          </div>
        ) : null} rightPanel={null} centerPanel={(
          <div className="lab-card lab-card--panel poly-team-card factorization-workspace">
            {isInputGridActivity ? (
              <>
                <InputGrid
                  activity={`factorization:${activity.id}`}
                  columns={inputGridWidget?.settings?.columns || 1}
                  className="factorization-input-grid"
                  labelClassName="activity-input-grid__label"
                  fields={isCommonFactorActivity ? inputFields.map((field) => ({
                    ...field,
                    value: inputAnswers[field.id] ?? '',
                    onChange: (value) => updateInput(field.id, value)
                  })) : undefined}
                  groups={inputGroups.map((group) => ({
                    ...group,
                    fields: (group.fields || []).map((field) => {
                      const fieldId = `${group.id}-${field.id}`;
                      return {
                        ...field,
                        id: fieldId,
                        value: inputAnswers[fieldId] || '',
                        onChange: (value) => updateInput(fieldId, value)
                      };
                    })
                  }))}
                />
                {isCommonFactorActivity && previewWidget ? <WidgetRenderer widgets={[{
                  ...previewWidget,
                  position: 'bottom',
                  settings: { ...previewWidget.settings, formula: commonFactorPreview }
                }]} position="bottom" /> : null}
              </>
            ) : isPlacementActivity ? (
              <>
                <PlacementBoard
                  activity={`factorization:${activity.id}`}
                  items={activity.items || []}
                  groups={activity.groups || []}
                  placements={placements}
                  onChange={setPlacements}
                  bankLabel={activity.bankLabel || ''}
                />
                {previewWidget ? <WidgetRenderer widgets={[{
                  ...previewWidget,
                  position: 'bottom',
                  settings: {
                    ...previewWidget.settings,
                    formula: isPlacementCorrect ? activity.solutionFormula || '' : ''
                  }
                }]} position="bottom" /> : null}
              </>
            ) : <>
              {activity.id === '1' ? <p className="factorization-target">{t('target')}: {selectedQuestion?.label}</p> : null}
              <AlgebraTiles
                activity={`factorization:${activity.id === '1' ? selectedQuestion.id : activity.id}`}
                mode={tileWidget.mode || tileWidget.layout}
                variables={tileWidget.settings?.variables}
                tileScoring={activity.id === '1' ? {
                  ...tileWidget.settings?.tileScoring,
                  distinctGroups: selectedQuestion?.factors?.length > 1
                    && (selectedQuestion.factors[0][0] !== selectedQuestion.factors[1][0]
                      || selectedQuestion.factors[0][1] !== selectedQuestion.factors[1][1])
                    ? [['top', 'left']]
                    : [],
                  regions: getQuestionRegionExpectations(selectedQuestion)
                } : tileWidget.settings?.tileScoring}
                regionFeedback={activity.id === '1' ? {
                  top: getAreaRegionCorrectness(tiles, 'top', selectedQuestion, tileWidget),
                  left: getAreaRegionCorrectness(tiles, 'left', selectedQuestion, tileWidget),
                  center: getAreaRegionCorrectness(tiles, 'center', selectedQuestion, tileWidget)
                } : null}
                tiles={tiles}
                onTilesChange={updateTiles}
                showSelectionHint={false}
                preserveTilesOnSessionStart={Boolean(tileWidget.settings?.preserveTilesOnSessionStart)}
              />
              {activity.id === '1' ? <p className={`factorization-status${isCorrect ? ' is-correct' : ''}`} aria-live="polite">{t(isCorrect ? 'correct' : 'incomplete')}</p> : null}
              {previewWidget ? <WidgetRenderer widgets={[{ ...previewWidget, position: 'bottom' }]} position="bottom" /> : null}
            </>}
          </div>
        )} />
      </section>
      {isTeacher ? <>
        <ActivitiesAccordion
          options={activityData.activities.map((item) => ({ value: item.id, label: `${item.code} ${item.title}` }))}
          value={activity.id} onChange={selectActivity} />
        {isCommonFactorActivity ? <DataAccordion
          title={activity.polynomialTitle || 'Πολυώνυμα'}
          label={activity.polynomialLabel || 'Επέλεξε πολυώνυμο'}
          selectId="factorization-common-factor-polynomial"
          value={selectedPolynomial?.id || ''}
          options={polynomials.map((polynomial) => ({ value: polynomial.id, label: polynomial.label }))}
          onChange={selectPolynomial}
          sessionActivityId={(polynomialId) => `${activity.id}::${polynomialId}`}
          sessionActivityLabel={(option) => `${activity.code} ${activity.title} — ${option?.label || ''}`}
        /> : isInputGridActivity ? <DataAccordion
          title={activity.questionSetTitle || 'Τριάδες τριωνύμων'}
          label={activity.questionSetLabel || 'Επίλεξε τριάδα'}
          selectId="factorization-trinomial-set"
          value={selectedQuestionSet?.id || ''}
          options={questionSets.map((questionSet) => ({ value: questionSet.id, label: questionSet.label }))}
          onChange={selectQuestionSet}
          sessionActivityId={(questionSetId) => `${activity.id}::${questionSetId}`}
          sessionActivityLabel={(option) => `${activity.code} ${activity.title} — ${option?.label || ''}`}
        /> : isPlacementActivity || activity.id !== '1' ? null : <DataAccordion
          title={labels.questions || 'Παραστάσεις'}
          label={labels.chooseQuestion || 'Επίλεξε παράσταση'}
          selectId="factorization-expression"
          value={selectedQuestion?.id || ''}
          options={questions.map((question) => ({ value: question.id, label: question.label }))}
          onChange={selectQuestion}
          sessionActivityId={(questionId) => `${activity.id}::${questionId}`}
          sessionActivityLabel={(option) => `${activity.code} ${activity.title} — ${option?.label || ''}`}
        />}
        <GroupsAccordion participants={participants.filter((participant) => participant.isConnected !== false)}
          columns={isCommonFactorActivity ? [
            ...inputFields.map((field) => ({
              key: field.id,
              label: field.label,
              hasResponse: (participant) => String(getParticipantActivityAnswers(participant, activity.id)[field.id] ?? '').trim() !== '',
              isCorrect: (participant) => isCommonFactorAnswerCorrect(
                getParticipantActivityAnswers(participant, activity.id)[field.id],
                field.id,
                getCommonFactorTarget(selectedPolynomial)
              ),
              render: (participant) => getParticipantActivityAnswers(participant, activity.id)[field.id] || '—'
            })),
            {
              key: 'score',
              label: t('score'),
              render: (participant) => {
                const target = getCommonFactorTarget(selectedPolynomial);
                const answers = getParticipantActivityAnswers(participant, activity.id);
                const correctCount = inputFields.filter((field) => (
                  isCommonFactorAnswerCorrect(answers[field.id], field.id, target)
                )).length;
                return `${correctCount} / ${inputFields.length}`;
              }
            }
          ] : isInputGridActivity ? inputGroups.flatMap((group) => group.fields.map((field) => {
            const fieldId = `${group.id}-${field.id}`;
            return {
              key: fieldId,
              label: `${group.legend.replace(/\\[()]/g, '')} — ${field.label}`,
              hasResponse: (participant) => String(getParticipantActivityAnswers(participant, activity.id)[fieldId] ?? '').trim() !== '',
              render: (participant) => getParticipantActivityAnswers(participant, activity.id)[fieldId] || '—'
            };
          })) : isPlacementActivity ? [] : activity.id === '1' ? [
            ...[
              { key: 'top', label: activityData.labels.resourceTable.topRegion, region: 'top' },
              { key: 'left', label: activityData.labels.resourceTable.leftRegion, region: 'left' },
              { key: 'bottom', label: activityData.labels.resourceTable.bottomRegion, region: 'center' }
            ].map(({ key, label, region }) => ({
              key,
              label,
              hasResponse: (participant) => getTilesInAreaRegion(participant.tiles, region).length > 0,
              isCorrect: (participant) => getAreaRegionCorrectness(participant.tiles, region, selectedQuestion, tileWidget),
              render: (participant) => getTilesInAreaRegion(participant.tiles, region)
                .map((tile) => `${tile.sign < 0 ? activityData.labels.resourceTable.negativeSign : activityData.labels.resourceTable.positiveSign}${tile.type}`)
                .join(' ') || activityData.labels.resourceTable.emptyValue
            })),
            {
              key: 'score',
              label: t('score'),
              render: (participant) => {
                const result = scoreQuestionRegions(participant.tiles, selectedQuestion, tileWidget);
                return `${result.score} / ${result.maxScore}`;
              }
            }
          ] : [
            { key: 'tiles', label: activityData.labels.resourceTable.tilesColumn, render: (participant) => `${activityData.labels.resourceTable.topRegion}: ${(participant.tiles || []).filter((tile) => (tile.y || 0) < 4 && (tile.x || 0) >= 6).map((tile) => `${tile.sign < 0 ? activityData.labels.resourceTable.negativeSign : activityData.labels.resourceTable.positiveSign}${tile.type}`).join(' ') || activityData.labels.resourceTable.emptyValue}${activityData.labels.resourceTable.regionSeparator}${activityData.labels.resourceTable.leftRegion}: ${(participant.tiles || []).filter((tile) => (tile.y || 0) >= 4 && (tile.x || 0) < 6).map((tile) => `${tile.sign < 0 ? activityData.labels.resourceTable.negativeSign : activityData.labels.resourceTable.positiveSign}${tile.type}`).join(' ') || activityData.labels.resourceTable.emptyValue}${activityData.labels.resourceTable.regionSeparator}${activityData.labels.resourceTable.centerRegion}: ${(participant.tiles || []).filter((tile) => (tile.y || 0) >= 4 && (tile.x || 0) >= 6).map((tile) => `${tile.sign < 0 ? activityData.labels.resourceTable.negativeSign : activityData.labels.resourceTable.positiveSign}${tile.type}`).join(' ') || activityData.labels.resourceTable.emptyValue}` },
            { key: 'progress', label: t('studentTableTitle'), render: (participant) => participant.isCorrect ? t('correct') : t('incomplete') }
          ]}
          emptyMessage={t('noStudents')} />
      </> : null}
      <GroupsAccordion role={role} studentName={studentName} activity={`factorization:${isInputGridActivity || isPlacementActivity || activity.id === '5' ? activity.id : selectedQuestion?.id}`} currentScore={tileScore.score} />
    </>
  );
}

