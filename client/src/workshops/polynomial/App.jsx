import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  FullScreenButton,
  TheoryButton,
  DataAccordion,
  ActivitiesAccordion,
  CollaborativeGeoGebra,
  GroupingDragDrop,
  HeroTitle,
  MathFormula,
  SharedCommonZoneLayout,
  SharedInputRow,
  InputGrid,
  OrderingBoard,
  GroupsAccordion,
  AlgebraTiles,
  randomIdentityColor,
  readIdentitySnapshot,
  readIdentityColor,
  readIdentityName,
  writeIdentityColor,
  writeIdentityName
} from '../../shared/components';
import { useSessionInputLogger } from '../../shared/components/activities/SessionLogContext';
import { getAlgebraTileRegionScore } from '../../shared/components/resources/algebraTileScoring';
import { SCORE_CORRECT, SCORE_INCORRECT, computeStudentScore, getAnswerFieldDefinitions } from './grading';
import storedActivityData from './data/activities.json';
const standaloneActivityDocuments = Object.values(import.meta.glob('./data/activities/*.json', {
  eager: true,
  import: 'default'
}));
import { resolveWorkshopDocument } from '../../shared/components/activities/activityDocument';
import WidgetRenderer from '../../shared/components/widgets/WidgetRenderer';
import './App.css';

const activityData = resolveWorkshopDocument(storedActivityData, standaloneActivityDocuments);
const { activities: ACTIVITY_LIBRARY, datasets: ALGEBRA_DATASETS, labels: POLYNOMIAL_LABELS = {} } = activityData;
const HIDDEN_SAVED_ACTIVITY_NAMES = new Set([
  'Άρτιοι μονοψήφιοι αριθμοί',
  'Επαλήθευση ζευγών σε εξίσωση',
  '2.4 Πράξεις με πολυώνυμα (πρόσθεση-αφαίρεση)'
]);
const getActivityDatasetId = (activityId) => ACTIVITY_LIBRARY.find((activity) => activity.id === activityId)?.datasetId;
const formatLabelTemplate = (template, term) => String(template || '').replace('{{term}}', String(term));

const formatMonomialFromParts = (coefficient, degreeX, degreeY) => {
  if (!Number.isFinite(coefficient) || coefficient === 0) {
    return '0';
  }

  const absCoefficient = Math.abs(coefficient);
  const includeCoefficient = absCoefficient !== 1 || (degreeX === 0 && degreeY === 0);
  const xPart = degreeX > 0 ? `x${degreeX > 1 ? `^${degreeX}` : ''}` : '';
  const yPart = degreeY > 0 ? `y${degreeY > 1 ? `^${degreeY}` : ''}` : '';
  const variablePart = `${xPart}${yPart}`;
  const coefficientPart = includeCoefficient ? String(absCoefficient) : '';

  return `${coefficientPart}${variablePart}` || String(absCoefficient);
};

const getOrderingScore = (rows, orderings) => (rows || []).reduce((score, row) => {
  const order = orderings?.[row.id];
  if (!Array.isArray(order) || order.length === 0) return score;
  const correctOrder = [...(row.items || [])]
    .sort((left, right) => Number(left.correctOrder) - Number(right.correctOrder))
    .map((item) => String(item.id));
  const isCorrect = order.length === correctOrder.length
    && correctOrder.every((itemId, index) => String(order[index]) === itemId);
  return score + (isCorrect ? SCORE_CORRECT : SCORE_INCORRECT);
}, 0);

const getOrderingScoreFromAnswers = (rows, answers) => {
  const orderings = {};
  (rows || []).forEach((row) => {
    try {
      const value = answers?.[`ordering:${row.id}`];
      if (typeof value === 'string' && value) orderings[row.id] = JSON.parse(value);
      else if (Array.isArray(value)) orderings[row.id] = value;
    } catch {
      // Ignore malformed saved row orders.
    }
  });
  return getOrderingScore(rows, orderings);
};

const getGroupingValidationState = (expressionItem, placements) => {
  const expressionItems = Array.isArray(expressionItem?.items) ? expressionItem.items : [];

  return expressionItems.reduce((state, item) => {
    const placedGroupId = placements?.[item.id] || null;
    if (!placedGroupId) {
      return state;
    }

    if (placedGroupId !== item.correctGroupId) {
      state.invalidItemIds.push(item.id);
    }
    return state;
  }, { invalidItemIds: [] });
};

const isCorrectAnswer = (value, expected) => {
  const actualText = String(value ?? '').trim();
  if (!actualText || expected === undefined || expected === null) {
    return false;
  }

  const actualNumber = Number(actualText);
  const expectedNumber = Number(expected);
  if (Number.isFinite(actualNumber) && Number.isFinite(expectedNumber)) {
    return actualNumber === expectedNumber;
  }

  return actualText.toLowerCase() === String(expected).trim().toLowerCase();
};

const DEFAULT_ACTIVITY_ID = ACTIVITY_LIBRARY[0].id;

const getCurrentStudentAnswerPayload = (
  selectedExpressionId,
  activeExpression,
  expressionDrafts,
  groupingPlacementsByExpression,
  teamAnswers,
  isGroupingActivity,
  isDegreeOnlyActivity,
  isMonomialResultActivity,
  isPolynomialResultActivity
) => {
  if (isGroupingActivity) {
    const placements = groupingPlacementsByExpression[selectedExpressionId] || {};
    const groupingItems = Array.isArray(activeExpression?.items) ? activeExpression.items : [];

    return groupingItems.reduce((answers, item) => {
      answers[`item-${item.id}`] = placements[item.id] || '';
      return answers;
    }, {});
  }

  const currentParts = expressionDrafts[selectedExpressionId] || activeExpression?.parts || [];

  if (isDegreeOnlyActivity) {
    const firstPart = currentParts[0] || {};
    return {
      degreeX: firstPart.degreeX || '',
      degreeY: firstPart.degreeY || '',
      totalDegree: firstPart.totalDegree || ''
    };
  }

  if (isPolynomialResultActivity) {
    return currentParts.reduce((answerMap, part, index) => {
      answerMap[`part-${index}-coefficient`] = part?.coefficient || '';
      answerMap[`part-${index}-degreeX`] = part?.degreeX || '';
      answerMap[`part-${index}-degreeY`] = part?.degreeY || '';
      return answerMap;
    }, {});
  }

  if (isMonomialResultActivity) {
    const firstPart = currentParts[0] || {};
    return {
      coefficient: firstPart.coefficient || '',
      degreeX: firstPart.degreeX || '',
      degreeY: firstPart.degreeY || ''
    };
  }

  return {
    coefficient: teamAnswers.coefficient || '',
    degreeX: teamAnswers.degreeX || '',
    degreeY: teamAnswers.degreeY || '',
    totalDegree: teamAnswers.totalDegree || ''
  };
};

const getStudentScoreForExpression = (student, fallbackExpression) => {
  const expressionCandidate = fallbackExpression || {};
  const expressionId = student?.expressionId || expressionCandidate.id;
  const matchedExpression = Object.values(ALGEBRA_DATASETS)
    .flatMap((dataset) => dataset.items)
    .find((item) => item.id === expressionId) || expressionCandidate;

  return computeStudentScore(student, matchedExpression, {
    scoreCorrect: matchedExpression?.scoreCorrect ?? SCORE_CORRECT,
    scoreIncorrect: matchedExpression?.scoreIncorrect ?? SCORE_INCORRECT
  });
};

const getAnswerColumnsForExpression = (expressionItem, t, labels, activityId, tileMode) => {
  if (expressionItem?.resultMode === 'geogebraArea') return [];
  if (expressionItem?.resultMode === 'algebraTiles') {
    const regions = labels.resourceTable.tileRegions[tileMode === 'equation' ? 'equation' : tileMode === 'area' || tileMode === 't-chart' ? 'area' : 'all'];
    return regions.map((region) => ({
      key: `algebraTiles-${region.id}`,
      label: region.label,
      render: (student) => summarizeAlgebraTiles(student.algebraTiles, tileMode, region.id, labels)
    }));
  }
  const fields = getAnswerFieldDefinitions(expressionItem);
  const groupingGroupTitleById = new Map((expressionItem?.groups || []).map((group) => [group.id, group.title || group.hint || group.id]));
  const groupingLabelByField = new Map(
    (expressionItem?.items || []).map((item) => [`item-${item.id}`, item.label])
  );

  return fields.map((fieldName) => {
    const partMatch = fieldName.match(/^part-(\d+)-(coefficient|degreeX|degreeY)$/);
    const label = partMatch
      ? partMatch[2] === 'coefficient' ? labels.coefficient : partMatch[2] === 'degreeX' ? labels.resourceTable.variableX : labels.resourceTable.variableY
      : groupingLabelByField.has(fieldName)
        ? groupingLabelByField.get(fieldName)
      : fieldName === 'coefficient'
        ? labels.coefficient
        : fieldName === 'degreeX'
          ? labels.degreeX
          : fieldName === 'degreeY'
            ? labels.degreeY
            : fieldName === 'totalDegree' && activityId === '1.1'
              ? labels.degreeXY
              : labels.totalDegree;

    return {
      key: fieldName,
      label,
      render: (student) => {
        const value = student?.answers?.[fieldName];
        return groupingGroupTitleById.get(value) || value || '-';
      }
    };
  });
};

const getAnswerHeaderGroupsForExpression = (expressionItem, labels) => {
  const fields = getAnswerFieldDefinitions(expressionItem);
  const groups = new Map();

  fields.forEach((fieldName) => {
    const match = fieldName.match(/^part-(\d+)-/);
    if (!match) {
      return;
    }

    const termIndex = Number(match[1]) + 1;
    if (!groups.has(termIndex)) {
      groups.set(termIndex, { label: formatLabelTemplate(labels.termHeader, termIndex), colSpan: 0 });
    }
    groups.get(termIndex).colSpan += 1;
  });

  return Array.from(groups.values());
};

const summarizeAlgebraTiles = (tiles, mode, selectedRegion = '', activityLabels = POLYNOMIAL_LABELS) => {
  const labels = activityLabels.resourceTable.tileLabels;
  const tableLabels = activityLabels.resourceTable;
  const format = (items) => {
    const counts = new Map();
    (items || []).forEach((tile) => counts.set(tile.type, (counts.get(tile.type) || 0) + (tile.sign < 0 ? -1 : 1)));
    const parts = [...counts.entries()].filter(([, count]) => count).map(([type, count], index) => {
      const isConstant = type === 'one';
      const termLabel = isConstant ? '' : labels[type] || type;
      const coefficient = Math.abs(count) === 1 && !isConstant ? '' : Math.abs(count);
      const sign = index === 0
        ? count < 0 ? tableLabels.negativeSign : ''
        : count < 0 ? ` ${tableLabels.negativeSign} ` : ` ${tableLabels.positiveSign} `;
      return `${sign}${coefficient}${termLabel}`;
    });
    return parts.join(tableLabels.termSeparator) || tableLabels.emptyValue;
  };
  if (mode === 'equation') return format(selectedRegion === 'left' ? tiles?.filter((tile) => tile.side !== 'right') : tiles?.filter((tile) => tile.side === 'right'));
  if (mode === 'area' || mode === 't-chart') {
    const filtered = tiles?.filter((tile) => {
      const spans = { one: [2, 2], x: [6, 2], y: [4, 2], x2: [6, 6], xy: [6, 4], y2: [4, 4] };
      const [widthBase, heightBase] = spans[tile.type] || [1, 1];
      const vertical = tile.orientation === 'vertical' && ['x', 'y', 'xy'].includes(tile.type);
      const centerX = (tile.x || 0) + (vertical ? heightBase : widthBase) / 2;
      const centerY = (tile.y || 0) + (vertical ? widthBase : heightBase) / 2;
      if (selectedRegion === 'top') return centerY < 4 && centerX >= 6;
      if (selectedRegion === 'left') return centerY >= 4 && centerX < 6;
      if (selectedRegion === 'center') return centerY >= 4 && centerX >= 6;
      return false;
    });
    return format(filtered);
  }
  return format(tiles);
};

export default function App({ role = 'teacher' }) {
  const { t } = useTranslation('interface');
  const navigate = useNavigate();
  const sessionLogging = useSessionInputLogger();
  const isTeacher = role === 'teacher';
  const isStudent = role === 'student';
  const requestedActivityId = new URLSearchParams(window.location.search).get('activity') || '';
  const initialActivityId = ACTIVITY_LIBRARY.some((activity) => activity.id === requestedActivityId)
    ? requestedActivityId
    : DEFAULT_ACTIVITY_ID;
  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const hasRegisteredRef = useRef(false);

  const [selectedActivityId, setSelectedActivityId] = useState(initialActivityId);
  const [selectedExpressionId, setSelectedExpressionId] = useState((ALGEBRA_DATASETS[getActivityDatasetId(initialActivityId)] || ALGEBRA_DATASETS.monomials).items[0].id);
  const [teamAnswers, setTeamAnswers] = useState({
    coefficient: '',
    degreeX: '',
    degreeY: '',
    totalDegree: ''
  });
  const [isSocketConnected, setIsSocketConnected] = useState(false);
  const [participants, setParticipants] = useState([]);
  const [activityStudents, setActivityStudents] = useState([]);
  const [scoreRecords, setScoreRecords] = useState([]);
  const [roster, setRoster] = useState([]);
  const [studentName, setStudentName] = useState(() => readIdentityName(`Student-${Math.floor(Math.random() * 900 + 100)}`));
  const [studentColor, setStudentColor] = useState(() => readIdentityColor(randomIdentityColor()));
  const [lastSentAnswers, setLastSentAnswers] = useState('');
  const [lessonGeogebraRoomId, setLessonGeogebraRoomId] = useState('');
  const [feedbackEnabled, setFeedbackEnabled] = useState(false);
  const [algebraTilesByExpression, setAlgebraTilesByExpression] = useState({});
  const [orderingBoardOrderings, setOrderingBoardOrderings] = useState({});
  const [polynomialTypePlacements, setPolynomialTypePlacements] = useState({});
  const [savedActivities, setSavedActivities] = useState([]);

  useEffect(() => {
    if (!isTeacher) return undefined;
    let cancelled = false;
    const loadActivities = () => fetch('/teacher/activities', { cache: 'no-store' })
      .then((response) => response.ok ? response.json() : [])
      .then((activities) => {
        if (!cancelled) setSavedActivities(Array.isArray(activities) ? activities : []);
      })
      .catch(() => {});

    loadActivities();
    const timer = window.setInterval(loadActivities, 10000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isTeacher]);

  useEffect(() => {
    function syncIdentity() {
      const next = readIdentitySnapshot({
        nameFallback: `Student-${Math.floor(Math.random() * 900 + 100)}`,
        colorFallback: randomIdentityColor()
      });
      setStudentName(next.name);
      setStudentColor(next.color);
    }

    syncIdentity();
    window.addEventListener('strobe:identity-change', syncIdentity);
    window.addEventListener('storage', syncIdentity);

    return () => {
      window.removeEventListener('strobe:identity-change', syncIdentity);
      window.removeEventListener('storage', syncIdentity);
    };
  }, []);

  const activeActivity = ACTIVITY_LIBRARY.find((activity) => activity.id === selectedActivityId);
  const labels = { ...POLYNOMIAL_LABELS, ...(activeActivity?.labels || {}) };
  const activityTitle = activeActivity?.title || '';
  const algebraTilesWidget = activeActivity?.widgets?.find((widget) => widget.type === 'algebra-tiles');
  const orderingBoardWidget = activeActivity?.widgets?.find((widget) => widget.type === 'ordering-board');
  const orderingBoardSettings = orderingBoardWidget?.settings || activeActivity?.resourceSettings || {};
  const polynomialTypeBoardWidget = activeActivity?.widgets?.find((widget) => widget.type === 'placement-board');
  const polynomialTypeBoardSettings = polynomialTypeBoardWidget?.settings || activeActivity?.resourceSettings || {};

  const activeDatasetId = getActivityDatasetId(selectedActivityId) || 'monomials';
  const activeDataset = ALGEBRA_DATASETS[activeDatasetId] || ALGEBRA_DATASETS.monomials;
  const activeItems = activeDataset.items;
  const [expressionDrafts, setExpressionDrafts] = useState(() => {
    const initialDrafts = {};
    Object.values(ALGEBRA_DATASETS).forEach((dataset) => {
      dataset.items.forEach((item) => {
        if (item.parts) {
          initialDrafts[item.id] = item.parts.map((part) => ({ ...part }));
        }
      });
    });
    return initialDrafts;
  });
  const [groupingPlacementsByExpression, setGroupingPlacementsByExpression] = useState(() => {
    const initialPlacements = {};
    Object.values(ALGEBRA_DATASETS).forEach((dataset) => {
      dataset.items.forEach((item) => {
        if (item.resultMode === 'grouping' && Array.isArray(item.items)) {
          initialPlacements[item.id] = item.items.reduce((placements, groupingItem) => {
            placements[groupingItem.id] = null;
            return placements;
          }, {});
        }
      });
    });
    return initialPlacements;
  });

  const expressionById = useMemo(() => {
    const map = {};
    Object.values(ALGEBRA_DATASETS).forEach((dataset) => {
      dataset.items.forEach((item) => {
        map[item.id] = item.expression;
      });
    });
    return map;
  }, []);
  const activeExpression = useMemo(
    () => activeItems.find((item) => item.id === selectedExpressionId) || activeItems[0],
    [activeItems, selectedExpressionId]
  );
  const activeExpressionParts = expressionDrafts[selectedExpressionId] || activeExpression?.parts || [];
  const activeGroupingPlacements = groupingPlacementsByExpression[selectedExpressionId] || {};
  const leftWidgetLabel = activeActivity.presentation?.leftWidgetTitle || labels.expression || t('expression');
  const answerPreviewLabel = activeActivity.presentation?.answerLabel || labels.answer || t('answer');
  const answerPreviewWidget = activeActivity.widgets?.find((widget) => widget.type === 'math-preview' && widget.region === 'bottom');

  const getExpressionPreview = (expressionItem, partsOverride = expressionItem?.parts) => {
    if (!expressionItem) {
      return '';
    }

    const slots = partsOverride && partsOverride.length > 0
      ? partsOverride
      : [{ coefficient: '', degreeX: '', degreeY: '' }];
    const rendered = slots.map((slot) => {
      const coefficient = slot.coefficient || '';
      const degreeX = slot.degreeX || '';
      const degreeY = slot.degreeY || '';
      return `${coefficient}x^{${degreeX}}y^{${degreeY}}`;
    });

    return rendered.join(expressionItem.connector || ' + ');
  };

  const getMonomialAnswerPreview = (parts) => {
    const coefficient = parts?.[0]?.coefficient || '';
    const degreeX = parts?.[0]?.degreeX || '';
    const degreeY = parts?.[0]?.degreeY || '';
    return `${coefficient}x^{${degreeX}}y^{${degreeY}}`;
  };

  const isMonomialGroupingActivity = selectedActivityId === '1.2';
  const isOrderingBoardActivity = activeActivity?.mode === 'ordering-board';
  const isPolynomialTypeGroupingActivity = activeActivity?.mode === 'placement-board';
  const isResourceBoardActivity = isOrderingBoardActivity || isPolynomialTypeGroupingActivity;
  const isLikeTermReductionActivity = selectedActivityId === '2.3';
  const isActivityAnswerBoard = isResourceBoardActivity || isLikeTermReductionActivity;
  const isPolynomialGroupingActivity = selectedActivityId === '2.5';
  const isPolynomialDegreeGroupingActivity = selectedActivityId === '2.7';
  const isGeogebraAreaActivity = selectedActivityId === '2.8';
  const isAlgebraTilesActivity = selectedActivityId === '2.6';
  const isGroupingActivity = isMonomialGroupingActivity || isLikeTermReductionActivity || isPolynomialGroupingActivity || isPolynomialDegreeGroupingActivity;
  const isDegreeOnlyActivity = selectedActivityId === '2.2';
  const isMonomialResultActivity = ['1.3', '1.4'].includes(selectedActivityId);
  const isPolynomialResultActivity = false;
  const isTemplateActivity = isMonomialResultActivity || isPolynomialResultActivity || isDegreeOnlyActivity;
  useEffect(() => {
    setOrderingBoardOrderings({});
    setPolynomialTypePlacements({});
  }, [selectedActivityId]);
  const polynomialTypeItems = Array.isArray(polynomialTypeBoardSettings.items) ? polynomialTypeBoardSettings.items : [];
  const polynomialTypeGroups = Array.isArray(polynomialTypeBoardSettings.groups) ? polynomialTypeBoardSettings.groups : [];
  const polynomialTypeGroupTitles = new Map(polynomialTypeGroups.map((group) => [group.id, group.title || group.id]));
  const polynomialTypeCurrentScore = polynomialTypeItems.reduce((total, item) => {
    const placement = polynomialTypePlacements[item.id];
    if (!placement) return total;
    return total + (placement === item.correctGroupId ? SCORE_CORRECT : SCORE_INCORRECT);
  }, 0);
  const invalidPolynomialTypeItemIds = feedbackEnabled
    ? polynomialTypeItems.filter((item) => polynomialTypePlacements[item.id]
      && polynomialTypePlacements[item.id] !== item.correctGroupId).map((item) => item.id)
    : [];
  const orderingRows = Array.isArray(orderingBoardSettings.rows)
    ? orderingBoardSettings.rows
    : Array.from({ length: Math.max(0, Number(orderingBoardSettings.rows) || 0) }, (_, index) => ({
      id: `row-${index + 1}`,
      items: orderingBoardSettings.items?.[index] || []
    }));
  const orderingAnswerColumns = orderingRows.map((row, index) => {
    const rowId = String(row.id || `row-${index + 1}`);
    const rowItems = row.items || orderingBoardSettings.items?.[index] || [];
    const labelsById = new Map(rowItems.map((item) => {
      const content = item.content || item.label || item.id;
      return [String(item.id), typeof content === 'object' ? content.alt || 'Image' : content];
    }));
    return {
      key: `ordering-${rowId}`,
      label: `Row ${index + 1}`,
      render: (student) => {
        let answer = [];
        try {
          answer = JSON.parse(student.answers?.[selectedActivityId]?.[`ordering:${rowId}`] || '[]');
        } catch {
          return '-';
        }
        return answer.map((id) => labelsById.get(String(id)) || id).join(' -> ') || '-';
      }
    };
  });
  const polynomialTypeAnswerColumns = polynomialTypeItems.map((item) => ({
    key: `polynomial-type-${item.id}`,
    label: item.content || item.label || item.id,
    render: (student) => polynomialTypeGroupTitles.get(student.answers?.[selectedActivityId]?.[item.id]) || '-'
  }));
  const likeTermReductionGroupTitles = new Map((activeExpression?.groups || []).map((group) => [group.id, group.title || group.hint || group.id]));
  const likeTermReductionAnswerColumns = (activeExpression?.items || []).map((item) => ({
    key: `like-term-${item.id}`,
    label: item.label || item.id,
    render: (student) => likeTermReductionGroupTitles.get(
      student.answers?.[selectedActivityId]?.[item.id] ?? student.answers?.[item.id]
    ) || '-'
  }));
  const expressionGeogebraRoomId = String(activeExpression?.geogebraRoomId || '').trim();
  const geogebraRoomId = isGeogebraAreaActivity
    ? String(lessonGeogebraRoomId || expressionGeogebraRoomId || 'polynomial-lab-2-8-area-2x').trim()
    : '';
  const leftExpressionText = activeExpression.expression;
  const resultInputValues = activeExpressionParts[0] || { coefficient: '', degreeX: '', degreeY: '' };
  const degreeOnlyInputValues = activeExpressionParts[0] || { degreeX: '', degreeY: '', totalDegree: '' };
  const degreeOnlyPreviewText = `\\deg_x = ${degreeOnlyInputValues.degreeX || ''}, \\deg_y = ${degreeOnlyInputValues.degreeY || ''}, \\deg_{xy} = ${degreeOnlyInputValues.totalDegree || ''}`;
  const rightPreviewText = isDegreeOnlyActivity
    ? degreeOnlyPreviewText
    : isMonomialResultActivity
      ? getMonomialAnswerPreview(activeExpressionParts)
      : getExpressionPreview(activeExpression, activeExpressionParts);
  const isInputIncorrect = (index, field, value) => {
    if (!feedbackEnabled) {
      return false;
    }
    const configuredField = activeExpression?.answerGroups?.flatMap((group) => group.fields || [])
      .find((entry) => entry.partIndex === index && entry.answerField === field);
    const correctAnswers = activeExpression?.correctAnswers;
    const expected = configuredField
      ? configuredField.correctAnswers ?? configuredField.correctAnswer
      : Array.isArray(correctAnswers)
        ? correctAnswers[index]?.[field]
        : correctAnswers?.[field];
    return !(Array.isArray(expected) ? expected : [expected]).some((answer) => isCorrectAnswer(value, answer));
  };
  const getExpressionOptionLabel = (item) => {
    if (isMonomialGroupingActivity && Array.isArray(item?.groups) && item.groups.length > 0) {
      return item.groups.map((group) => group.hint).join(' | ');
    }

    return item?.expression || item?.id || '';
  };
  const renderWrappedExpression = (expression) => {
    const terms = String(expression || '').match(/[+-]?\s*[^+-]+/g) || [String(expression || '')];
    return (
      <div className="poly-wrapped-expression">
        {terms.map((term, index) => <MathFormula key={`${term}-${index}`} formula={`\\(${term.trim()}\\)`} />)}
      </div>
    );
  };
  const groupingItems = useMemo(
    () => (activeExpression?.items || []).map((item) => ({
      id: item.id,
      content: <MathFormula formula={`\\(${item.label}\\)`} />,
      source: item.source
    })),
    [activeExpression]
  );
  const groupingGroups = useMemo(
    () => (activeExpression?.groups || []).map((group) => ({
      id: group.id,
      title: isGroupingActivity && !isPolynomialDegreeGroupingActivity ? '' : group.title,
      hint: group.hint ? <MathFormula formula={`\\(${group.hint}\\)`} /> : null
    })),
    [activeExpression, isGroupingActivity, isPolynomialDegreeGroupingActivity]
  );
  const groupingValidationState = useMemo(
    () => getGroupingValidationState(activeExpression, activeGroupingPlacements),
    [activeExpression, activeGroupingPlacements]
  );
  const invalidGroupingItemIds = groupingValidationState.invalidItemIds;
  const groupingLockedItemIds = useMemo(() => {
    if (!isPolynomialGroupingActivity || invalidGroupingItemIds.length === 0) {
      return [];
    }

    const invalidSet = new Set(invalidGroupingItemIds);
    return (activeExpression?.items || [])
      .map((item) => item.id)
      .filter((itemId) => !invalidSet.has(itemId));
  }, [isPolynomialGroupingActivity, invalidGroupingItemIds, activeExpression]);
  const polynomialGroupingResult = useMemo(() => {
    if (!isPolynomialGroupingActivity) {
      return null;
    }

    const expressionItems = Array.isArray(activeExpression?.items) ? activeExpression.items : [];
    const groups = Array.isArray(activeExpression?.groups) ? activeExpression.groups : [];
    const resultOrder = Array.isArray(activeExpression?.resultOrder)
      ? activeExpression.resultOrder
      : groups.map((group) => group.id);

    const termStrings = resultOrder.map((groupId) => {
      const group = groups.find((entry) => entry.id === groupId);
      if (!group) {
        return null;
      }

      const placedItems = expressionItems.filter((item) => (
        item.correctGroupId === groupId && activeGroupingPlacements[item.id] === groupId
      ));
      if (placedItems.length === 0) {
        return null;
      }

      const coefficientSum = placedItems.reduce((sum, item) => sum + Number(item.coefficient || 0), 0);
      if (coefficientSum === 0) {
        return null;
      }
      return {
        id: groupId,
        value: formatMonomialFromParts(coefficientSum, group.degreeX || 0, group.degreeY || 0),
        coefficientSum
      };
    }).filter(Boolean);

    const formula = termStrings.length > 0
      ? termStrings.reduce((accumulator, term, index) => {
        if (index === 0) {
          return term.coefficientSum < 0 ? `-${term.value}` : term.value;
        }
        return `${accumulator} ${term.coefficientSum < 0 ? '-' : '+'} ${term.value}`;
      }, '')
      : '';

    const isComplete = resultOrder.length > 0 && termStrings.length === resultOrder.length;
    return { formula, isComplete };
  }, [isPolynomialGroupingActivity, activeExpression, activeGroupingPlacements]);
  const likeTermReductionPreview = useMemo(() => {
    if (!isLikeTermReductionActivity) {
      return '';
    }

    const groups = Array.isArray(activeExpression?.groups) ? activeExpression.groups : [];
    const items = Array.isArray(activeExpression?.items) ? activeExpression.items : [];
    return groups.map((group) => {
      const coefficientSum = items
        .filter((item) => item.correctGroupId === group.id && activeGroupingPlacements[item.id] === group.id)
        .reduce((sum, item) => sum + Number(item.coefficient || 0), 0);
      return coefficientSum === 0 ? null : {
        sign: coefficientSum < 0 ? '-' : '+',
        value: formatMonomialFromParts(coefficientSum, group.degreeX || 0, group.degreeY || 0)
      };
    }).filter(Boolean).reduce((formula, term) => {
      if (!formula) return term.sign === '-' ? `-${term.value}` : term.value;
      return `${formula} ${term.sign} ${term.value}`;
    }, '');
  }, [isLikeTermReductionActivity, activeExpression, activeGroupingPlacements]);

  const updateExpressionPart = (index, field, value) => {
    setExpressionDrafts((prevDrafts) => {
      const nextParts = [...(prevDrafts[selectedExpressionId] || activeExpression?.parts || [])];
      nextParts[index] = { ...(nextParts[index] || {}), [field]: value };
      return {
        ...prevDrafts,
        [selectedExpressionId]: nextParts
      };
    });
  };

  const answerGroups = (activeExpression?.answerGroups || []).map((group) => ({
    ...group,
    columns: activeExpression.answerLayout?.columns || 3,
    fields: (group.fields || []).map((field) => ({
      ...field,
      className: 'lab-field poly-team-field',
      label: activeExpression.answerLayout?.columnLabels?.[field.answerField === 'coefficient' ? 0 : field.answerField === 'degreeX' ? 1 : 2] || '',
      min: field.min,
      max: field.max,
      step: field.step,
      type: 'text',
      allowIntegers: true,
      allowDecimals: false,
      value: activeExpressionParts[field.partIndex]?.[field.answerField] ?? '',
      invalid: isInputIncorrect(field.partIndex, field.answerField, activeExpressionParts[field.partIndex]?.[field.answerField]),
      onChange: (value) => updateExpressionPart(field.partIndex, field.answerField, value)
    }))
  }));

  const setGroupingPlacements = (nextPlacements) => {
    if (isPolynomialGroupingActivity && invalidGroupingItemIds.length > 0) {
      const changedItemIds = Object.keys(nextPlacements).filter(
        (itemId) => (activeGroupingPlacements?.[itemId] || null) !== (nextPlacements?.[itemId] || null)
      );

      const invalidSet = new Set(invalidGroupingItemIds);
      const touchesNonInvalidItem = changedItemIds.some((itemId) => !invalidSet.has(itemId));
      if (touchesNonInvalidItem) {
        return;
      }
    }

    setGroupingPlacementsByExpression((prev) => ({
      ...prev,
      [selectedExpressionId]: nextPlacements
    }));
  };

  const sortedParticipants = useMemo(
    () => [...participants]
      .filter((student) => student && student.isConnected !== false)
      .sort((a, b) => String(a.name || a.username || '').localeCompare(String(b.name || b.username || ''))),
    [participants]
  );

  const orderingBoardParticipants = useMemo(() => {
    if (!isActivityAnswerBoard) return sortedParticipants;
    const sessionStudentsByName = new Map(activityStudents.map((student) => [
      String(student.name || '').trim().toLocaleLowerCase(), student
    ]));
    const participantsByName = new Map(sortedParticipants.map((student) => {
      const name = String(student.name || student.username || '').trim().toLocaleLowerCase();
      const loggedStudent = sessionStudentsByName.get(name);
      return [name, loggedStudent ? { ...student, ...loggedStudent, isConnected: student.isConnected } : student];
    }));
    sessionStudentsByName.forEach((student, name) => {
      if (!participantsByName.has(name)) participantsByName.set(name, student);
    });
    return [...participantsByName.values()].sort((left, right) => (
      String(left.name || left.username || '').localeCompare(String(right.name || right.username || ''))
    ));
  }, [activityStudents, isActivityAnswerBoard, sortedParticipants]);

  useEffect(() => {
    if (!isTeacher || !isActivityAnswerBoard) {
      setActivityStudents([]);
      return undefined;
    }
    let cancelled = false;
    const refreshStudents = () => fetch(`/api/session-logs/active/polynomial-lab/students?activityId=${encodeURIComponent(selectedActivityId)}`, { cache: 'no-store' })
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        if (!cancelled) setActivityStudents(Array.isArray(payload?.students) ? payload.students : []);
      })
      .catch(() => {});
    refreshStudents();
    const timer = window.setInterval(refreshStudents, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isTeacher, isActivityAnswerBoard, selectedActivityId, sessionLogging?.activeSessionId]);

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
        // Keep the last available score values if a refresh fails.
      }
    };

    refreshScores();
    const timer = window.setInterval(refreshScores, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isTeacher, sessionLogging?.scoreVisible]);

  const expectedAnswers = {
    coefficient: activeExpression?.coefficient ?? '-',
    degreeX: activeExpression?.degreeX ?? '-',
    degreeY: activeExpression?.degreeY ?? '-',
    totalDegree: activeExpression?.totalDegree ?? '-'
  };

  const setActivity = (nextId) => {
    if (nextId.startsWith('saved:')) {
      const activityPath = nextId.slice('saved:'.length);
      const separator = activityPath.indexOf('/');
      const resource = activityPath.slice(0, separator);
      const filename = activityPath.slice(separator + 1);
      fetch(`/teacher/activities/${encodeURIComponent(resource)}/${encodeURIComponent(filename)}`, { cache: 'no-store' })
        .then((response) => {
          if (!response.ok) throw new Error('Activity could not be loaded.');
          return response.json();
        })
        .then((activity) => fetch('/teacher/classroom/selection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ app: 'activity-runner', activity })
        }))
        .then((response) => {
          if (!response.ok) throw new Error('Activity could not be opened for the classroom.');
          navigate('/workshops/activities/teacher');
        })
        .catch((error) => window.alert(error.message));
      return;
    }

    const nextDatasetId = getActivityDatasetId(nextId);
    const nextDataset = ALGEBRA_DATASETS[nextDatasetId] || ALGEBRA_DATASETS.monomials;
    const nextExpression = nextDataset.items[0]?.id || '';
    setSelectedActivityId(nextId);
    setSelectedExpressionId(nextExpression);
    setTeamAnswers({ coefficient: '', degreeX: '', degreeY: '', totalDegree: '' });
  };

  const setExpression = (nextExpressionId) => {
    setSelectedExpressionId(nextExpressionId);
    setTeamAnswers({ coefficient: '', degreeX: '', degreeY: '', totalDegree: '' });

  };

  const setFeedbackOption = (enabled) => {
    setFeedbackEnabled(enabled);
  };

  const setTeamField = (field, value) => {
    setTeamAnswers((prev) => ({ ...prev, [field]: value }));
  };

  const updateAlgebraTiles = (tiles) => {
    setAlgebraTilesByExpression((current) => ({ ...current, [selectedExpressionId]: tiles }));
    if (isStudent) sendSocketMessage({ type: 'algebra_tiles_update', expressionId: selectedExpressionId, tiles });
  };

  const ownParticipant = participants.find((participant) => String(participant.name || participant.username || '').trim().toLocaleLowerCase() === studentName.trim().toLocaleLowerCase());
  const currentStudentTiles = ownParticipant?.algebraTiles || [];
  const studentScoreTiles = isStudent
    ? algebraTilesByExpression[selectedExpressionId] || currentStudentTiles
    : currentStudentTiles;

  const sendSocketMessage = (payload) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return false;
    }

    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  };

  useEffect(() => {
    let cancelled = false;

    const clearReconnect = () => {
      if (!reconnectTimerRef.current) {
        return;
      }
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    };

    const registerCurrentRole = () => {
      if (hasRegisteredRef.current) {
        return;
      }

      if (isStudent) {
        sendSocketMessage({ type: 'register_student', name: studentName, color: studentColor });
      } else {
        sendSocketMessage({ type: 'register_teacher', name: studentName || 'Teacher' });
      }
      sendSocketMessage({ type: 'request_state' });
      hasRegisteredRef.current = true;
    };

    const connect = () => {
      if (cancelled) {
        return;
      }

      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${protocol}://${window.location.host}/ws/polynomial-lab`);
      wsRef.current = ws;

      ws.addEventListener('open', () => {
        if (cancelled) {
          return;
        }
        setIsSocketConnected(true);
        hasRegisteredRef.current = false;
        registerCurrentRole();
      });

      ws.addEventListener('message', (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }

        if (message?.type !== 'polynomial_state') {
          return;
        }

        if (isStudent && message.lesson && typeof message.lesson === 'object') {
          const nextActivity = String(message.lesson.activityId || '').trim();
          const nextDatasetId = String(message.lesson.datasetId || message.lesson.datasetKey || '').trim();
          const nextExpressionId = String(message.lesson.expressionId || '').trim();
          const nextGeogebraRoomId = String(message.lesson.geogebraRoomId || '').trim();

          if (nextActivity && ACTIVITY_LIBRARY.some((activity) => activity.id === nextActivity)) {
            setSelectedActivityId(nextActivity);
          }

          if (nextDatasetId && ALGEBRA_DATASETS[nextDatasetId] && nextExpressionId) {
            setSelectedExpressionId((prev) => {
              if (prev === nextExpressionId) {
                return prev;
              }
              return nextExpressionId;
            });
          }

          if (nextExpressionId && !(nextDatasetId && ALGEBRA_DATASETS[nextDatasetId])) {
            setSelectedExpressionId(nextExpressionId);
          }

          setLessonGeogebraRoomId(nextGeogebraRoomId);
          setFeedbackEnabled(Boolean(message.lesson.feedbackEnabled));
        }

        if (Array.isArray(message.participants)) {
          setParticipants(message.participants);
        }

        if (Array.isArray(message.roster)) {
          setRoster(message.roster);
        }

      });

      ws.addEventListener('close', () => {
        if (cancelled) {
          return;
        }
        setIsSocketConnected(false);
        hasRegisteredRef.current = false;
        clearReconnect();
        reconnectTimerRef.current = setTimeout(connect, 1000);
      });

      ws.addEventListener('error', () => {
        if (!cancelled) {
          setIsSocketConnected(false);
        }
      });
    };

    connect();

    return () => {
      cancelled = true;
      clearReconnect();
      const ws = wsRef.current;
      wsRef.current = null;
      hasRegisteredRef.current = false;

      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
    };
  }, [isStudent]);

  useEffect(() => {
    if (isStudent || !isSocketConnected) {
      return;
    }

    const datasetId = getActivityDatasetId(selectedActivityId) || 'monomials';
    const expression = activeItems.find((item) => item.id === selectedExpressionId);
    sendSocketMessage({
      type: 'teacher_lesson',
      lesson: {
        activityId: selectedActivityId,
        datasetId,
        expressionId: selectedExpressionId,
        geogebraRoomId: String(expression?.geogebraRoomId || lessonGeogebraRoomId || '').trim(),
        feedbackEnabled
      }
    });
  }, [
    isStudent,
    isSocketConnected,
    selectedActivityId,
    selectedExpressionId,
    activeItems,
    lessonGeogebraRoomId,
    feedbackEnabled
  ]);

  useEffect(() => {
    if (!isSocketConnected) {
      return;
    }

    if (isStudent) {
      sendSocketMessage({ type: 'register_student', name: studentName, color: studentColor });
      return;
    }

    sendSocketMessage({ type: 'register_teacher', name: studentName || 'Teacher' });
  }, [isSocketConnected, isStudent, studentColor, studentName]);

  useEffect(() => {
    if (!isStudent || !isSocketConnected) {
      return;
    }

    if (isResourceBoardActivity || isGeogebraAreaActivity) {
      return;
    }

    const payload = {
      type: 'student_answers',
      expressionId: selectedExpressionId,
      answers: getCurrentStudentAnswerPayload(
        selectedExpressionId,
        activeExpression,
        expressionDrafts,
        groupingPlacementsByExpression,
        teamAnswers,
        isGroupingActivity,
        isDegreeOnlyActivity,
        isMonomialResultActivity,
        isPolynomialResultActivity
      )
    };

    const serialized = JSON.stringify(payload);
    if (serialized === lastSentAnswers) {
      return;
    }

    setLastSentAnswers(serialized);
    sendSocketMessage(payload);
  }, [
    isStudent,
    isSocketConnected,
    selectedExpressionId,
    teamAnswers,
    lastSentAnswers,
    expressionDrafts,
    groupingPlacementsByExpression,
    activeExpression,
    isGroupingActivity,
    isDegreeOnlyActivity,
    isMonomialResultActivity,
    isPolynomialResultActivity,
    isResourceBoardActivity
  ]);

  useEffect(() => {
    const datasetId = getActivityDatasetId(selectedActivityId);
    if (selectedActivityId && datasetId) {
      const dataset = ALGEBRA_DATASETS[datasetId];
      if (dataset && dataset.items.length > 0) {
        setSelectedExpressionId((prev) => {
          if (dataset.items.some((item) => item.id === prev)) {
            return prev;
          }
          return dataset.items[0].id;
        });
      }
    }
  }, [selectedActivityId]);

  const currentStudentAnswers = getCurrentStudentAnswerPayload(
    selectedExpressionId,
    activeExpression,
    expressionDrafts,
    groupingPlacementsByExpression,
    teamAnswers,
    isGroupingActivity,
    isDegreeOnlyActivity,
    isMonomialResultActivity,
    isPolynomialResultActivity
  );
  const hasCurrentStudentAnswer = Object.values(currentStudentAnswers || {}).some((value) => String(value ?? '').trim() !== '');
  const algebraTileMode = algebraTilesWidget?.mode || algebraTilesWidget?.layout || 'simplified';
  const currentStudentScore = activeExpression?.resultMode === 'algebraTiles'
    ? getAlgebraTileRegionScore(studentScoreTiles, algebraTileMode, activeExpression.tileScoring).score
    : isOrderingBoardActivity
      ? getOrderingScore(orderingRows, orderingBoardOrderings)
      : isLikeTermReductionActivity
        ? (activeExpression?.items || []).reduce((total, item) => {
          const placement = activeGroupingPlacements[item.id];
          if (!placement) return total;
          return total + (placement === item.correctGroupId ? SCORE_CORRECT : SCORE_INCORRECT);
        }, 0)
        : isPolynomialTypeGroupingActivity
          ? polynomialTypeCurrentScore
          : hasCurrentStudentAnswer
            ? computeStudentScore({ answers: currentStudentAnswers }, activeExpression, {
              scoreCorrect: activeExpression?.scoreCorrect ?? SCORE_CORRECT,
              scoreIncorrect: activeExpression?.scoreIncorrect ?? SCORE_INCORRECT
            })
            : 0;
  const activityScoreKey = isPolynomialTypeGroupingActivity
    ? `polynomial:${selectedActivityId}:classification`
    : `polynomial:${selectedActivityId}:${selectedExpressionId}`;
  const showScoreColumn = Boolean(sessionLogging?.scoreVisible);

  return (
    <>
      <HeroTitle title={`${activityData.workshop.title} - ${activityTitle}`} />

      <section className="common-zone lab-zone">
        <FullScreenButton />
        <TheoryButton theory={activeActivity?.theory} instructions={activeActivity?.objective} />
        <SharedCommonZoneLayout
          className={isGeogebraAreaActivity ? 'poly-neural-zone--geogebra' : ''}
          isGroupingMode={isGroupingActivity || isPolynomialTypeGroupingActivity}
        >
          {!isGeogebraAreaActivity && !isResourceBoardActivity ? (
            <div className="lab-card lab-card--highlight poly-expression-card" aria-label={t('expressionType')}>
              <p className="lab-mini-label poly-mini-label">{leftWidgetLabel}</p>
              {isGroupingActivity ? (
                null
              ) : (
                <div className="lab-math-box poly-expression-math">
                  {renderWrappedExpression(leftExpressionText)}
                </div>
              )}
            </div>
          ) : null}

          <div className={`lab-card lab-card--panel poly-team-card ${isGeogebraAreaActivity ? 'poly-team-card--geogebra' : ''}`.trim()}>
            {isPolynomialTypeGroupingActivity ? (
              <GroupingDragDrop
                key={selectedActivityId}
                items={polynomialTypeItems.map((item) => ({ id: item.id, content: item.content || item.label || item.id }))}
                groups={polynomialTypeGroups}
                placements={polynomialTypePlacements}
                onChange={setPolynomialTypePlacements}
                invalidItemIds={invalidPolynomialTypeItemIds}
                activity={`polynomial:${selectedActivityId}:classification`}
                bankLabel={polynomialTypeBoardSettings.bankLabel || ''}
              />
            ) : isOrderingBoardActivity ? (
              <OrderingBoard
                key={selectedActivityId}
                {...orderingBoardSettings}
                orderings={orderingBoardOrderings}
                onChange={setOrderingBoardOrderings}
                activity={`polynomial:${selectedActivityId}:${selectedExpressionId}`}
              />
            ) : isGroupingActivity ? (
              <div className="poly-grouping-panel">
                {isLikeTermReductionActivity && (
                  <div className="poly-grouping-equation">
                    <div className="poly-grouping-expression-card">
                      {renderWrappedExpression(activeExpression?.expression)}
                    </div>
                  </div>
                )}
                {isPolynomialGroupingActivity && (
                  <div className="poly-grouping-equation">
                    <div className="poly-grouping-expression-card">
                      <MathFormula formula={`\\(${activeExpression.expression}\\)`} />
                    </div>
                  </div>
                )}
                <GroupingDragDrop
                  delimiters={activeExpression?.delimiters || []}
                  delimiterGroupBy={activeExpression?.delimiterGroupBy || ''}
                  delimiterBetween={activeExpression?.delimiterBetween || ''}
                  activity={`polynomial:${selectedActivityId}:${selectedExpressionId}`}
                  items={groupingItems}
                  groups={groupingGroups}
                  placements={activeGroupingPlacements}
                  onChange={setGroupingPlacements}
                  invalidItemIds={feedbackEnabled ? invalidGroupingItemIds : []}
                  disabledItemIds={groupingLockedItemIds}
                  bankLabel={activeDataset.presentation?.groupingBankLabel || ''}
                />
                {(isPolynomialGroupingActivity || isPolynomialDegreeGroupingActivity) && (
                  <>
                    {invalidGroupingItemIds.length > 0 && (
                      <p className="poly-grouping-warning">{t('wrongPlacement')}</p>
                    )}
                    {isPolynomialGroupingActivity && answerPreviewWidget && (
                      <WidgetRenderer
                        widgets={[{
                          ...answerPreviewWidget,
                          position: 'bottom',
                          settings: {
                            ...answerPreviewWidget.settings,
                            answerMode: 'grouping',
                            formula: polynomialGroupingResult?.formula || ''
                          }
                        }]}
                        position="bottom"
                      />
                    )}
                  </>
                )}
                {isLikeTermReductionActivity && answerPreviewWidget && (
                  <WidgetRenderer
                    widgets={[{
                      ...answerPreviewWidget,
                      position: 'bottom',
                      settings: {
                        ...answerPreviewWidget.settings,
                        answerMode: 'grouping',
                        formula: likeTermReductionPreview
                      }
                    }]}
                    position="bottom"
                  />
                )}
              </div>
            ) : isAlgebraTilesActivity ? (
              <AlgebraTiles
                activity={`polynomial:${selectedActivityId}:${selectedExpressionId}`}
                mode={algebraTilesWidget?.mode || algebraTilesWidget?.layout || 'simplified'}
                tileScoring={activeExpression?.tileScoring}
                key={selectedExpressionId}
                tiles={isStudent ? currentStudentTiles : algebraTilesByExpression[selectedExpressionId]}
                onTilesChange={updateAlgebraTiles}
              />
            ) : isGeogebraAreaActivity ? (
              <div className="poly-geogebra-area-panel">
                <CollaborativeGeoGebra
                  roomId={geogebraRoomId}
                  sessionApp="polynomial-lab"
                  className="poly-geogebra-board"
                  showStatus={false}
                  editable={isTeacher || Boolean(sessionLogging?.activeSessionId)}
                  showPermissionControls={isTeacher}
                  showToolBar={false}
                  showAlgebraView={false}
                  showAlgebraInput={false}
                  showMenuBar={false}
                  showResetIcon={false}
                  showZoomButtons={false}
                  showFullscreenButton={false}
                  showSuggestionButtons={false}
                />
              </div>
            ) : isTemplateActivity ? (
              <div className="poly-template-answer-panel">
                {answerGroups.length ? <div className="poly-answer-groups">
                  {answerGroups.map((group) => <fieldset key={group.id} className="poly-answer-group">
                    {group.legend ? <legend><MathFormula formula={group.legend} /></legend> : null}
                    <SharedInputRow
                      boxes={group.fields.map((field) => ({
                        ...field,
                        id: field.id,
                        inputClassName: `shared-input-box__input${field.invalid ? ' poly-input--invalid' : ''}`,
                        onChange: (event) => field.onChange(event.target.value)
                      }))}
                      activity={`polynomial:${selectedActivityId}:${selectedExpressionId}`}
                      hideLabels={false}
                      className="poly-answer-row"
                    />
                  </fieldset>)}
                </div> : <InputGrid
                  activity={`polynomial:${selectedActivityId}:${selectedExpressionId}`}
                  columns={2}
                  className="lab-input-grid poly-team-grid"
                  labelClassName="shared-input-box__label"
                  fields={isDegreeOnlyActivity ? [
                    { id: 'degree-x', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'degreeX', degreeOnlyInputValues.degreeX) ? ' poly-input--invalid' : ''}`, label: labels.degreeX, value: degreeOnlyInputValues.degreeX, onChange: (value) => updateExpressionPart(0, 'degreeX', value) },
                    { id: 'degree-y', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'degreeY', degreeOnlyInputValues.degreeY) ? ' poly-input--invalid' : ''}`, label: labels.degreeY, value: degreeOnlyInputValues.degreeY, onChange: (value) => updateExpressionPart(0, 'degreeY', value) },
                    { id: 'total-degree', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'totalDegree', degreeOnlyInputValues.totalDegree) ? ' poly-input--invalid' : ''}`, label: labels.totalDegree, value: degreeOnlyInputValues.totalDegree, onChange: (value) => updateExpressionPart(0, 'totalDegree', value) }
                  ] : isPolynomialResultActivity ? activeExpressionParts.flatMap((part, index) => ([
                    { id: `part-${index}-coefficient`, className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(index, 'coefficient', part.coefficient) ? ' poly-input--invalid' : ''}`, label: formatLabelTemplate(labels.termCoefficient, index + 1), value: part.coefficient || '', onChange: (value) => updateExpressionPart(index, 'coefficient', value) },
                    { id: `part-${index}-degree-x`, className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(index, 'degreeX', part.degreeX) ? ' poly-input--invalid' : ''}`, label: formatLabelTemplate(labels.termDegreeX, index + 1), value: part.degreeX || '', onChange: (value) => updateExpressionPart(index, 'degreeX', value) },
                    { id: `part-${index}-degree-y`, className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(index, 'degreeY', part.degreeY) ? ' poly-input--invalid' : ''}`, label: formatLabelTemplate(labels.termDegreeY, index + 1), value: part.degreeY || '', onChange: (value) => updateExpressionPart(index, 'degreeY', value) }
                  ])) : [
                    { id: 'coefficient', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'coefficient', resultInputValues.coefficient) ? ' poly-input--invalid' : ''}`, label: labels.coefficient, value: resultInputValues.coefficient, onChange: (value) => updateExpressionPart(0, 'coefficient', value) },
                    { id: 'degree-x', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'degreeX', resultInputValues.degreeX) ? ' poly-input--invalid' : ''}`, label: labels.degreeX, value: resultInputValues.degreeX, onChange: (value) => updateExpressionPart(0, 'degreeX', value) },
                    { id: 'degree-y', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'degreeY', resultInputValues.degreeY) ? ' poly-input--invalid' : ''}`, label: labels.degreeY, value: resultInputValues.degreeY, onChange: (value) => updateExpressionPart(0, 'degreeY', value) }
                  ]}
                />}

                {!isDegreeOnlyActivity && (answerPreviewWidget ? (
                  <WidgetRenderer widgets={[{
                    ...answerPreviewWidget,
                    position: 'bottom',
                    settings: {
                      ...answerPreviewWidget.settings,
                      formula: rightPreviewText,
                      answerMode: answerPreviewWidget.settings.answerMode || activeExpression?.resultMode || '',
                      answerParts: activeExpressionParts
                    }
                  }]} position="bottom" />
                ) : (
                  <div className="lab-preview poly-preview-panel">
                    <p className="lab-mini-label poly-mini-label">{answerPreviewLabel}</p>
                    <div className="lab-math-box lab-math-box--compact poly-expression-math poly-expression-math--small">
                      {renderWrappedExpression(rightPreviewText)}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <InputGrid
                activity={`polynomial:${selectedActivityId}:${selectedExpressionId}`}
                columns={2}
                className="lab-input-grid poly-team-grid"
                labelClassName="shared-input-box__label"
                fields={[
                  { id: 'coefficient', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'coefficient', teamAnswers.coefficient) ? ' poly-input--invalid' : ''}`, label: labels.coefficient, value: teamAnswers.coefficient, onChange: (value) => setTeamField('coefficient', value) },
                  { id: 'degree-x', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'degreeX', teamAnswers.degreeX) ? ' poly-input--invalid' : ''}`, label: labels.degreeX, value: teamAnswers.degreeX, onChange: (value) => setTeamField('degreeX', value) },
                  { id: 'degree-y', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'degreeY', teamAnswers.degreeY) ? ' poly-input--invalid' : ''}`, label: labels.degreeY, value: teamAnswers.degreeY, onChange: (value) => setTeamField('degreeY', value) },
                  { id: 'total-degree', className: 'shared-input-box lab-field poly-team-field', inputClassName: `shared-input-box__input${isInputIncorrect(0, 'totalDegree', teamAnswers.totalDegree) ? ' poly-input--invalid' : ''}`, label: selectedActivityId === '1.1' ? labels.degreeXY : labels.totalDegree, value: teamAnswers.totalDegree, onChange: (value) => setTeamField('totalDegree', value) }
                ]}
              />
            )}
          </div>
        </SharedCommonZoneLayout>
      </section>

      {isTeacher && (
        <>
          <ActivitiesAccordion
            options={ACTIVITY_LIBRARY.map((activity) => ({
              value: activity.id,
              label: activity.title
            })).concat(savedActivities.filter((activity) => (
              !['input-grid', 'input-grid-collab'].includes(activity.resource)
              && !HIDDEN_SAVED_ACTIVITY_NAMES.has(String(activity.name || '').trim())
            )).map((activity) => ({
              value: `saved:${activity.resource}/${activity.filename}`,
              label: `${activity.name} (${t(`activityBuilder.resourceNames.${activity.resource}`, { ns: 'interface', defaultValue: activity.resource })})`
            })))}
            value={selectedActivityId}
            onChange={setActivity}
          />

          {!isResourceBoardActivity ? <DataAccordion
            title={t('expression')}
            label={t('expression')}
            icon="??"
            selectId="poly-expression"
            value={selectedExpressionId}
            options={activeItems}
            onChange={setExpression}
            wrapperClassName="lab-data-section data-section poly-data-menu"
            groupClassName="lab-select-group poly-select-group"
            getOptionLabel={getExpressionOptionLabel}
          /> : null}

          <GroupsAccordion
            participants={orderingBoardParticipants}
            onFeedbackChange={setFeedbackOption}
            columns={[
              ...(isPolynomialTypeGroupingActivity
                ? polynomialTypeAnswerColumns
                : isLikeTermReductionActivity
                  ? likeTermReductionAnswerColumns
                : isOrderingBoardActivity
                  ? orderingAnswerColumns
                : getAnswerColumnsForExpression(activeExpression, t, labels, selectedActivityId, algebraTilesWidget?.mode || algebraTilesWidget?.layout || 'simplified')),
              ...(showScoreColumn ? [
                {
                  key: 'activityScore',
                  label: t('score'),
                  render: (student) => {
                    if (isPolynomialTypeGroupingActivity) {
                      const answers = student.answers?.[selectedActivityId] || {};
                      const score = polynomialTypeItems.reduce((total, item) => {
                        const groupId = answers[item.id];
                        if (!polynomialTypeGroupTitles.has(groupId)) return total;
                        return total + (groupId === item.correctGroupId ? SCORE_CORRECT : SCORE_INCORRECT);
                      }, 0);
                      return Number(score.toFixed(2));
                    }
                    if (isLikeTermReductionActivity) {
                      const answers = student.answers?.[selectedActivityId] || {};
                      const score = (activeExpression?.items || []).reduce((total, item) => {
                        const groupId = answers[item.id] ?? student.answers?.[item.id];
                        if (!(activeExpression?.groups || []).some((group) => group.id === groupId)) return total;
                        return total + (groupId === item.correctGroupId ? SCORE_CORRECT : SCORE_INCORRECT);
                      }, 0);
                      return Number(score.toFixed(2));
                    }
                    if (isOrderingBoardActivity) {
                      return Number(getOrderingScoreFromAnswers(
                        orderingRows,
                        student.answers?.[selectedActivityId] || {}
                      ).toFixed(2));
                    }
                    const participantName = String(student.username || student.name || student.displayName || '').trim().toLocaleLowerCase();
                    const record = scoreRecords.find((entry) => String(entry.name || '').trim().toLocaleLowerCase() === participantName);
                    const value = record?.activities?.[activityScoreKey];
                    return Number.isFinite(Number(value)) ? Number(Number(value).toFixed(2)) : '-';
                  }
                }
              ] : [])
            ]}
            headerGroups={isResourceBoardActivity ? [] : getAnswerHeaderGroupsForExpression(activeExpression, labels)}
            emptyMessage={t('noStudents')}
            tableClassName={isPolynomialTypeGroupingActivity ? 'groups-accordion__table--wide' : ''}
          />

        </>
      )}

      <GroupsAccordion
        role={role}
        studentName={studentName}
        activity={isPolynomialTypeGroupingActivity
          ? `polynomial:${selectedActivityId}:classification`
          : (!isResourceBoardActivity || isOrderingBoardActivity)
            ? `polynomial:${selectedActivityId}:${selectedExpressionId}`
            : ''}
        currentScore={currentStudentScore}
        hidePanel
      />
    </>
  );
}

