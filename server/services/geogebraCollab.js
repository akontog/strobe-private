const { sanitizeString } = require('../utils/helpers');
const { getAppBySlug } = require('../apps/registry');
const { appendRecord, getActiveSession, getActiveSessionForApp } = require('./sessionLogs');

const ROOM_EVENT = 'geogebra:join';
const ELEVATED_ROLES = new Set(['teacher', 'admin']);

function normalizeInputGridBound(value, side) {
  const text = String(value ?? '').trim().toLowerCase().replace(/∞/g, 'inf').replace(/−/g, '-');
  if (side === 'lower' && ['-inf', '-infinity'].includes(text)) return '-inf';
  if (side === 'upper' && ['inf', '+inf', 'infinity', '+infinity'].includes(text)) return 'inf';
  const number = Number(text);
  if (text && Number.isFinite(number)) return String(number);
  return side === 'lower' ? '-inf' : 'inf';
}

function initGeogebraCollab({ io, recordCommunication, sessionManager, geogebraLessonStore }) {
  const rooms = new Map();
  const socketRoom = new Map();
  const socketSessionApps = new Map();
  const monitorSockets = new Set();
  const activityFeed = [];
  const algebraTileRooms = new Map();
  const algebraTileSocketRooms = new Map();
  const numberLineRooms = new Map();
  const numberLineSocketRooms = new Map();
  const cartesianPlaneRooms = new Map();
  const cartesianPlaneSocketRooms = new Map();
  const vennRooms = new Map();
  const vennSocketRooms = new Map();
  const optionsGridRooms = new Map();
  const optionsGridSocketRooms = new Map();
  const placementBoardRooms = new Map();
  const placementBoardSocketRooms = new Map();
  const inputGridRooms = new Map();
  const inputGridSocketRooms = new Map();

  function getInputGridRoom(roomId) {
    const id = `input-grid-${cleanRoomId(roomId || 'input-grid-default')}`;
    if (!inputGridRooms.has(id)) inputGridRooms.set(id, {
      id,
      settings: {
        rows: 2,
        columns: 2,
        applyToAll: false,
        applyProperties: ['min', 'max', 'step'],
        fields: [1, 2, 3, 4].map((index) => ({ id: `cell-${index}`, label: `Input ${index}`, min: null, max: null, step: 1, correctAnswerType: 'exact', correctAnswer: '', correctAnswers: [], correctAnswerMin: '-inf', correctAnswerMax: 'inf', minInclusive: true, maxInclusive: true }))
      },
      answers: {},
      teacherSockets: new Set()
    });
    return inputGridRooms.get(id);
  }

  function sendInputGridState(room, clearAnswers = false) {
    io.to(room.id).emit('input-grid:state', { roomId: room.id, settings: room.settings, clearAnswers });
    room.teacherSockets.forEach((teacherSocket) => {
      if (teacherSocket.connected) teacherSocket.emit('input-grid:responses', { roomId: room.id, answers: room.answers });
      else room.teacherSockets.delete(teacherSocket);
    });
  }

  function registerInputGridHandlers(socket) {
    socket.on('input-grid:join', (data = {}) => {
      const room = getInputGridRoom(data.roomId);
      const previousRoom = inputGridSocketRooms.get(socket.id);
      if (previousRoom && previousRoom.id !== room.id) {
        previousRoom.teacherSockets.delete(socket);
        delete previousRoom.answers[socket.id];
        socket.leave(previousRoom.id);
        sendInputGridState(previousRoom);
      }
      socket.join(room.id);
      inputGridSocketRooms.set(socket.id, room);
      const isTeacher = isElevated(getUserFromSocket(socket));
      if (isTeacher) room.teacherSockets.add(socket);
      socket.emit('input-grid:state', { roomId: room.id, settings: room.settings, ownAnswers: room.answers[socket.id]?.answers || {} });
      if (isTeacher) socket.emit('input-grid:responses', { roomId: room.id, answers: room.answers });
    });

    socket.on('input-grid:settings', (data = {}) => {
      const room = inputGridSocketRooms.get(socket.id);
      if (!room || getInputGridRoom(data.roomId).id !== room.id || !isElevated(getUserFromSocket(socket))) return;
      const settings = data.settings || {};
      const rows = Math.max(1, Math.min(20, Number(settings.rows) || 1));
      const columns = Math.max(1, Math.min(20, Number(settings.columns) || 1));
      const fields = Array.from({ length: rows * columns }, (_, index) => {
        const field = settings.fields?.[index] || {};
        const min = field.min === '' || field.min === null || field.min === undefined ? null : Number(field.min);
        const max = field.max === '' || field.max === null || field.max === undefined ? null : Number(field.max);
        const correctAnswerType = ['exact', 'minimum', 'set', 'interval'].includes(field.correctAnswerType) ? field.correctAnswerType : 'exact';
        return {
          id: `cell-${index + 1}`,
          label: sanitizeString(field.label, 100) || `Input ${index + 1}`,
          min: Number.isFinite(min) ? min : null,
          max: Number.isFinite(max) ? max : null,
          step: Number.isFinite(Number(field.step)) && Number(field.step) > 0 ? Number(field.step) : 1,
          correctAnswerType,
          correctAnswer: field.correctAnswer === '' || field.correctAnswer === null || field.correctAnswer === undefined ? '' : sanitizeString(field.correctAnswer, 200),
          correctAnswers: Array.isArray(field.correctAnswers) ? field.correctAnswers.slice(0, 100).map((answer) => sanitizeString(answer, 200)).filter(Boolean) : [],
          correctAnswerMin: normalizeInputGridBound(field.correctAnswerMin, 'lower'),
          correctAnswerMax: normalizeInputGridBound(field.correctAnswerMax, 'upper'),
          minInclusive: field.minInclusive !== false,
          maxInclusive: field.maxInclusive !== false
        };
      });
      room.settings = {
        rows,
        columns,
        fields,
        applyToAll: settings.applyToAll === true,
        applyProperties: Array.isArray(settings.applyProperties) ? settings.applyProperties.filter((property) => ['min', 'max', 'step', 'correctAnswerType', 'correctAnswer', 'correctAnswers', 'correctAnswerMin', 'correctAnswerMax', 'minInclusive', 'maxInclusive'].includes(property)) : []
      };
      room.answers = {};
      sendInputGridState(room, true);
    });

    socket.on('input-grid:answers', (data = {}) => {
      const room = inputGridSocketRooms.get(socket.id);
      if (!room || getInputGridRoom(data.roomId).id !== room.id) return;
      const user = getUserFromSocket(socket);
      if (!isElevated(user) && !getActiveSessionForApp(normalizeSessionApp(data.sessionApp))) return;
      const allowedFields = new Set(room.settings.fields.map((field) => field.id));
      const submittedAnswers = data.answers && typeof data.answers === 'object' && !Array.isArray(data.answers) ? data.answers : {};
      const answers = Object.fromEntries(Object.entries(submittedAnswers).flatMap(([fieldId, value]) => (
        allowedFields.has(fieldId) ? [[fieldId, sanitizeString(value, 500)]] : []
      )));
      room.answers[socket.id] = { name: sanitizeString(data.name, 80) || user.displayName || 'Student', answers };
      socket.emit('input-grid:own-answer', { roomId: room.id, answers });
      room.teacherSockets.forEach((teacherSocket) => {
        if (teacherSocket.connected) teacherSocket.emit('input-grid:responses', { roomId: room.id, answers: room.answers });
      });
    });
  }

  function getPlacementBoardRoom(roomId) {
    const id = `placement-board-${cleanRoomId(roomId || 'placement-board-default')}`;
    if (!placementBoardRooms.has(id)) placementBoardRooms.set(id, {
      id,
      settings: { elements: '1:12', groups: 'A,B' },
      placements: {}
    });
    return placementBoardRooms.get(id);
  }

  function sendPlacementBoardState(room) {
    io.to(room.id).emit('placement-board:state', { roomId: room.id, settings: room.settings, placements: room.placements });
  }

  function registerPlacementBoardHandlers(socket) {
    socket.on('placement-board:join', (data = {}) => {
      const room = getPlacementBoardRoom(data.roomId);
      const previousRoom = placementBoardSocketRooms.get(socket.id);
      if (previousRoom && previousRoom.id !== room.id) socket.leave(previousRoom.id);
      socket.join(room.id);
      placementBoardSocketRooms.set(socket.id, room);
      socket.emit('placement-board:state', { roomId: room.id, settings: room.settings, placements: room.placements });
    });

    socket.on('placement-board:settings', (data = {}) => {
      const room = placementBoardSocketRooms.get(socket.id);
      if (!room || getPlacementBoardRoom(data.roomId).id !== room.id || !isElevated(getUserFromSocket(socket))) return;
      const settings = data.settings || {};
      room.settings = {
        elements: sanitizeString(settings.elements, 1000) || '1:12',
        groups: sanitizeString(settings.groups, 500) || 'A,B'
      };
      room.placements = {};
      sendPlacementBoardState(room);
    });

    socket.on('placement-board:placements', (data = {}) => {
      const room = placementBoardSocketRooms.get(socket.id);
      if (!room || getPlacementBoardRoom(data.roomId).id !== room.id || !data.placements || typeof data.placements !== 'object' || Array.isArray(data.placements)) return;
      const user = getUserFromSocket(socket);
      if (!isElevated(user) && !getActiveSessionForApp(normalizeSessionApp(data.sessionApp))) return;
      const groupIds = new Set(room.settings.groups.split(',').map((group) => group.trim()).filter(Boolean).slice(0, 12).map((group, index) => `group-${index + 1}`));
      room.placements = Object.fromEntries(Object.entries(data.placements).flatMap(([itemId, groupId]) => {
        if (!/^option-([1-9]\d{0,2})$/.test(itemId)) return [];
        if (groupId === null || groupIds.has(groupId)) return [[itemId, groupId]];
        return [];
      }));
      sendPlacementBoardState(room);
    });
  }

  function getOptionsGridRoom(roomId) {
    const id = `options-grid-${cleanRoomId(roomId || 'options-grid-default')}`;
    if (!optionsGridRooms.has(id)) optionsGridRooms.set(id, { id, settings: { options: '1:12', rows: 3, columns: 4 }, selections: {} });
    return optionsGridRooms.get(id);
  }

  function sendOptionsGridState(room) {
    io.to(room.id).emit('options-grid:state', { roomId: room.id, settings: room.settings, selections: room.selections });
  }

  function registerOptionsGridHandlers(socket) {
    socket.on('options-grid:join', (data = {}) => {
      const room = getOptionsGridRoom(data.roomId);
      const previousRoom = optionsGridSocketRooms.get(socket.id);
      if (previousRoom && previousRoom.id !== room.id) {
        delete previousRoom.selections[socket.id];
        socket.leave(previousRoom.id);
        sendOptionsGridState(previousRoom);
      }
      socket.join(room.id);
      optionsGridSocketRooms.set(socket.id, room);
      socket.emit('options-grid:state', { roomId: room.id, settings: room.settings, selections: room.selections });
    });

    socket.on('options-grid:settings', (data = {}) => {
      const room = optionsGridSocketRooms.get(socket.id);
      if (!room || getOptionsGridRoom(data.roomId).id !== room.id || !isElevated(getUserFromSocket(socket))) return;
      const settings = data.settings || {};
      const rows = Math.max(1, Math.min(20, Number(settings.rows) || 1));
      const columns = Math.max(1, Math.min(20, Number(settings.columns) || 1));
      room.settings = { options: sanitizeString(settings.options, 2000) || '1:12', rows, columns };
      room.selections = {};
      sendOptionsGridState(room);
    });

    socket.on('options-grid:select', (data = {}) => {
      const room = optionsGridSocketRooms.get(socket.id);
      if (!room || getOptionsGridRoom(data.roomId).id !== room.id) return;
      const user = getUserFromSocket(socket);
      if (!isElevated(user) && !getActiveSessionForApp(normalizeSessionApp(data.sessionApp))) return;
      const optionId = sanitizeString(data.optionId, 100);
      const optionNumber = Number(optionId.match(/^option-(\d+)$/)?.[1]);
      delete room.selections[socket.id];
      if (optionId && optionNumber > 0 && optionNumber <= room.settings.rows * room.settings.columns) {
        room.selections[socket.id] = {
          optionId,
          name: sanitizeString(data.name, 80) || user.displayName || 'Student',
          color: cleanColor(data.color) || '#4ECDC4'
        };
      }
      else delete room.selections[socket.id];
      sendOptionsGridState(room);
    });
  }

  function getVennRoom(roomId) {
    const id = `venn-${cleanRoomId(roomId || 'venn-default')}`;
    if (!vennRooms.has(id)) vennRooms.set(id, {
      id,
      placements: {},
      settings: {
        sets: [{ id: 'set-a', title: 'A' }, { id: 'set-b', title: 'B' }],
        relations: [{ first: 'set-a', second: 'set-b', relation: 'intersecting' }],
        elements: '1:20'
      }
    });
    return vennRooms.get(id);
  }

  function sendVennState(room) {
    io.to(room.id).emit('venn:state', { roomId: room.id, placements: room.placements, settings: room.settings });
  }

  function registerVennHandlers(socket) {
    socket.on('venn:join', (data = {}) => {
      const room = getVennRoom(data.roomId);
      const previousRoom = vennSocketRooms.get(socket.id);
      if (previousRoom && previousRoom.id !== room.id) socket.leave(previousRoom.id);
      socket.join(room.id);
      vennSocketRooms.set(socket.id, room);
      socket.emit('venn:state', { roomId: room.id, placements: room.placements, settings: room.settings });
    });

    socket.on('venn:settings', (data = {}) => {
      const room = vennSocketRooms.get(socket.id);
      if (!room || getVennRoom(data.roomId).id !== room.id || !isElevated(getUserFromSocket(socket))) return;
      const settings = data.settings || {};
      const sets = Array.isArray(settings.sets) ? settings.sets.slice(0, 4).map((set, index) => ({
        id: `set-${String.fromCharCode(97 + index)}`,
        title: sanitizeString(set?.title, 24) || String.fromCharCode(65 + index)
      })) : room.settings.sets;
      if (sets.length < 1) return;
      const setIds = new Set(sets.map((set) => set.id));
      const validRelations = new Set(['disjoint', 'intersecting', 'subset']);
      const relations = Array.isArray(settings.relations) ? settings.relations.flatMap((relation) => {
        const first = String(relation?.first || '');
        const second = String(relation?.second || '');
        return first !== second && setIds.has(first) && setIds.has(second) && validRelations.has(relation?.relation)
          ? [{ first, second, relation: relation.relation }]
          : [];
      }) : room.settings.relations;
      room.settings = {
        sets,
        relations,
        elements: sanitizeString(settings.elements, 1000) || '1:20'
      };
      room.placements = {};
      sendVennState(room);
    });

    socket.on('venn:placements', (data = {}) => {
      const room = vennSocketRooms.get(socket.id);
      if (!room || getVennRoom(data.roomId).id !== room.id || !data.placements || typeof data.placements !== 'object' || Array.isArray(data.placements)) return;
      const user = getUserFromSocket(socket);
      if (!isElevated(user) && !getActiveSessionForApp(normalizeSessionApp(data.sessionApp))) return;
      const sets = room.settings.sets;
      const allowedRegions = new Set(sets.length === 1
        ? ['inside', 'outside']
        : sets.length === 2
          ? (room.settings.relations[0]?.relation === 'disjoint'
            ? ['left', 'right', 'outside']
            : room.settings.relations[0]?.relation === 'subset'
              ? ['superset-only', 'subset', 'outside']
            : ['left', 'intersection', 'right', 'outside'])
          : Array.from({ length: 2 ** sets.length }, (_, mask) => {
            const members = sets.filter((set, index) => mask & (1 << index)).map((set) => set.id);
            const invalid = room.settings.relations.some((relation) => {
              const firstInside = members.includes(relation.first);
              const secondInside = members.includes(relation.second);
              return (relation.relation === 'disjoint' && firstInside && secondInside)
                || (relation.relation === 'subset' && firstInside && !secondInside);
            });
            return invalid ? null : members.length ? `region-${members.join('-')}` : 'outside';
          }).filter(Boolean));
      room.placements = Object.fromEntries(Object.entries(data.placements).flatMap(([itemId, placement]) => {
        if (!/^option-([1-9]\d{0,2})$/.test(itemId)) return [];
        if (placement === null || allowedRegions.has(placement)) return [[itemId, placement]];
        if (placement?.region && allowedRegions.has(placement.region)) {
          const x = Number(placement.x);
          const y = Number(placement.y);
          if (Number.isFinite(x) && Number.isFinite(y)) {
            return [[itemId, { region: placement.region, x: Math.max(2, Math.min(98, x)), y: Math.max(4, Math.min(96, y)) }]];
          }
        }
        if (placement?.region === 'outside') {
          const x = Number(placement.x);
          const y = Number(placement.y);
          if (Number.isFinite(x) && Number.isFinite(y)) {
            return [[itemId, { region: 'outside', x: Math.max(2, Math.min(98, x)), y: Math.max(4, Math.min(96, y)) }]];
          }
        }
        return [];
      }));
      sendVennState(room);
    });

    socket.on('venn:clear-room', (data = {}) => {
      const room = vennSocketRooms.get(socket.id);
      const user = getUserFromSocket(socket);
      if (!room || getVennRoom(data.roomId).id !== room.id || !isElevated(user)) {
        socket.emit('venn:clear-room:ack', { requestId: data.requestId, ok: false });
        return;
      }
      room.placements = {};
      sendVennState(room);
      socket.emit('venn:clear-room:ack', { requestId: data.requestId, ok: true });
    });
  }

  function getNumberLineRoom(roomId) {
    const cleanedRoomId = sanitizeString(roomId || 'number-line-default', 80) || 'number-line-default';
    const id = `number-line-${cleanedRoomId}`;
    if (!numberLineRooms.has(id)) numberLineRooms.set(id, { id, marks: new Map() });
    return numberLineRooms.get(id);
  }

  function sendNumberLineState(room) {
    io.to(room.id).emit('number-line:state', { roomId: room.id, marks: [...room.marks.values()] });
  }

  function registerNumberLineHandlers(socket) {
    socket.on('number-line:join', (data = {}) => {
      const room = getNumberLineRoom(data.roomId);
      const previousRoom = numberLineSocketRooms.get(socket.id);
      if (previousRoom && previousRoom.id !== room.id) {
        previousRoom.marks.delete(socket.id);
        socket.leave(previousRoom.id);
        sendNumberLineState(previousRoom);
      }
      socket.join(room.id);
      numberLineSocketRooms.set(socket.id, room);
      const user = getUserFromSocket(socket);
      const existing = room.marks.get(socket.id);
      if (existing) room.marks.set(socket.id, {
        id: socket.id,
        ...existing,
        name: sanitizeString(data.name, 80) || user.displayName || 'Student',
        color: cleanColor(data.color) || '#4ECDC4'
      });
      socket.emit('number-line:state', { roomId: room.id, marks: [...room.marks.values()] });
      sendNumberLineState(room);
    });

    socket.on('number-line:mark', (data = {}) => {
      const room = numberLineSocketRooms.get(socket.id);
      if (!room || getNumberLineRoom(data.roomId).id !== room.id) return;
      const user = getUserFromSocket(socket);
      if (!isElevated(user) && !getActiveSessionForApp(normalizeSessionApp(data.sessionApp))) return;
      const kind = data.kind === 'interval' ? 'interval' : 'point';
      const value = Number(data.value);
      const start = Number(data.start);
      const end = Number(data.end);
      if (kind === 'point' && !Number.isFinite(value)) return;
      if (kind === 'interval' && (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)) return;
      room.marks.set(socket.id, {
        id: socket.id,
        kind,
        ...(kind === 'point' ? { value: Math.max(-1000000, Math.min(1000000, value)) } : {
          start: Math.max(-1000000, Math.min(1000000, start)),
          end: Math.max(-1000000, Math.min(1000000, end)),
          leftClosed: Boolean(data.leftClosed),
          rightClosed: Boolean(data.rightClosed)
        }),
        name: sanitizeString(data.name, 80) || user.displayName || 'Student',
        color: cleanColor(data.color) || '#4ECDC4'
      });
      sendNumberLineState(room);
    });

    socket.on('number-line:clear', (data = {}) => {
      const room = numberLineSocketRooms.get(socket.id);
      if (!room || getNumberLineRoom(data.roomId).id !== room.id) return;
      const user = getUserFromSocket(socket);
      if (!isElevated(user) && !getActiveSessionForApp(normalizeSessionApp(data.sessionApp))) return;
      if (!room.marks.delete(socket.id)) return;
      sendNumberLineState(room);
    });

    socket.on('number-line:clear-room', (data = {}) => {
      const room = numberLineSocketRooms.get(socket.id);
      const user = getUserFromSocket(socket);
      if (!room || getNumberLineRoom(data.roomId).id !== room.id || !isElevated(user)) {
        socket.emit('number-line:clear-room:ack', { requestId: data.requestId, ok: false, message: 'Only a teacher can clear the number line.' });
        return;
      }
      room.marks.clear();
      sendNumberLineState(room);
      socket.emit('number-line:clear-room:ack', { requestId: data.requestId, ok: true });
    });
  }

  function getCartesianPlaneRoom(roomId) {
    const cleanedRoomId = sanitizeString(roomId || 'cartesian-plane-default', 80) || 'cartesian-plane-default';
    const id = `cartesian-plane-${cleanedRoomId}`;
    if (!cartesianPlaneRooms.has(id)) cartesianPlaneRooms.set(id, { id, participants: new Map(), settings: null });
    return cartesianPlaneRooms.get(id);
  }

  function normalizeCartesianPlaneSettings(settings = {}) {
    const minX = Number(settings.minX);
    const maxX = Number(settings.maxX);
    const minY = Number(settings.minY);
    const maxY = Number(settings.maxY);
    if (![minX, maxX, minY, maxY].every(Number.isFinite) || maxX <= minX || maxY <= minY) return null;
    const parseLimit = (value) => {
      if (value === null || value === undefined || value === '') return null;
      const parsed = Number(value);
      return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
    };
    const mode = settings.mode === 'lines' ? 'lines' : 'points';
    const maxPoints = parseLimit(settings.maxPoints);
    const maxLines = parseLimit(settings.maxLines);
    const targets = Array.isArray(settings.targets) ? settings.targets.slice(0, 100).map((point) => ({
      x: Number(point?.x),
      y: Number(point?.y)
    })).filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y)) : [];
    return { minX, maxX, minY, maxY, mode, targets, maxPoints, maxLines };
  }

  function sendCartesianPlaneState(room) {
    io.to(room.id).emit('cartesian-plane:state', { roomId: room.id, participants: [...room.participants.values()], settings: room.settings });
  }

  function registerCartesianPlaneHandlers(socket) {
    socket.on('cartesian-plane:join', (data = {}) => {
      const room = getCartesianPlaneRoom(data.roomId);
      const previousRoom = cartesianPlaneSocketRooms.get(socket.id);
      if (previousRoom && previousRoom.id !== room.id) {
        previousRoom.participants.delete(socket.id);
        socket.leave(previousRoom.id);
        sendCartesianPlaneState(previousRoom);
      }
      socket.join(room.id);
      cartesianPlaneSocketRooms.set(socket.id, room);
      const user = getUserFromSocket(socket);
      if (isElevated(user)) room.settings = normalizeCartesianPlaneSettings(data.settings) || room.settings;
      const existing = room.participants.get(socket.id);
      if (existing) room.participants.set(socket.id, {
        ...existing,
        name: sanitizeString(data.name, 80) || user.displayName || 'Student',
        color: cleanColor(data.color) || '#4ECDC4'
      });
      socketSessionApps.set(socket.id, normalizeSessionApp(data.sessionApp));
      socket.emit('cartesian-plane:state', { roomId: room.id, participants: [...room.participants.values()], settings: room.settings });
      sendCartesianPlaneState(room);
    });

    socket.on('cartesian-plane:settings', (data = {}) => {
      const room = cartesianPlaneSocketRooms.get(socket.id);
      const user = getUserFromSocket(socket);
      const settings = normalizeCartesianPlaneSettings(data.settings);
      if (!room || getCartesianPlaneRoom(data.roomId).id !== room.id || !isElevated(user) || !settings) return;
      room.settings = settings;
      sendCartesianPlaneState(room);
    });

    socket.on('cartesian-plane:point', (data = {}) => {
      const room = cartesianPlaneSocketRooms.get(socket.id);
      if (!room || getCartesianPlaneRoom(data.roomId).id !== room.id) return;
      const user = getUserFromSocket(socket);
      if (room.settings?.mode === 'lines') return;
      const x = Number(data.point?.x);
      const y = Number(data.point?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1000000 || Math.abs(y) > 1000000) return;
      const existing = room.participants.get(socket.id) || { id: socket.id, points: [] };
      if (existing.points.length >= 200
        || (Number.isInteger(room.settings?.maxPoints) && existing.points.length >= room.settings.maxPoints)) return;
      existing.points.push({ id: `${socket.id}-${Date.now()}-${existing.points.length}`, x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) });
      existing.name = sanitizeString(data.name, 80) || user.displayName || 'Student';
      existing.color = cleanColor(data.color) || '#4ECDC4';
      room.participants.set(socket.id, existing);
      sendCartesianPlaneState(room);
    });

    socket.on('cartesian-plane:line', (data = {}) => {
      const room = cartesianPlaneSocketRooms.get(socket.id);
      if (!room || getCartesianPlaneRoom(data.roomId).id !== room.id || room.settings?.mode !== 'lines') return;
      const user = getUserFromSocket(socket);
      const start = { x: Number(data.line?.start?.x), y: Number(data.line?.start?.y) };
      const end = { x: Number(data.line?.end?.x), y: Number(data.line?.end?.y) };
      const values = [start.x, start.y, end.x, end.y];
      if (!values.every(Number.isFinite)
        || values.some((value) => Math.abs(value) > 1000000)
        || Math.hypot(end.x - start.x, end.y - start.y) < 0.01) return;
      const existing = room.participants.get(socket.id) || { id: socket.id, points: [], lines: [] };
      existing.lines = Array.isArray(existing.lines) ? existing.lines : [];
      if (existing.lines.length >= 200
        || (Number.isInteger(room.settings.maxLines) && existing.lines.length >= room.settings.maxLines)) return;
      existing.lines.push({
        id: `${socket.id}-line-${Date.now()}-${existing.lines.length}`,
        start: { x: Number(start.x.toFixed(4)), y: Number(start.y.toFixed(4)) },
        end: { x: Number(end.x.toFixed(4)), y: Number(end.y.toFixed(4)) }
      });
      existing.name = sanitizeString(data.name, 80) || user.displayName || 'Student';
      existing.color = cleanColor(data.color) || '#4ECDC4';
      room.participants.set(socket.id, existing);
      sendCartesianPlaneState(room);
    });

    socket.on('cartesian-plane:remove-line', (data = {}) => {
      const room = cartesianPlaneSocketRooms.get(socket.id);
      if (!room || getCartesianPlaneRoom(data.roomId).id !== room.id || room.settings?.mode !== 'lines') return;
      const participant = room.participants.get(socket.id);
      if (!participant || !Array.isArray(participant.lines)) return;
      const index = participant.lines.findIndex((line) => line.id === data.lineId);
      if (index < 0) return;
      participant.lines.splice(index, 1);
      if (!participant.lines.length && !participant.points?.length) room.participants.delete(socket.id);
      else room.participants.set(socket.id, participant);
      sendCartesianPlaneState(room);
    });

    socket.on('cartesian-plane:remove-point', (data = {}) => {
      const room = cartesianPlaneSocketRooms.get(socket.id);
      if (!room || getCartesianPlaneRoom(data.roomId).id !== room.id) return;
      const participant = room.participants.get(socket.id);
      if (!participant) return;
      const index = participant.points.findIndex((point, pointIndex) => data.pointId
        ? point.id === data.pointId
        : pointIndex === Number(data.pointIndex));
      if (index < 0) return;
      participant.points.splice(index, 1);
      if (!participant.points.length) room.participants.delete(socket.id);
      else room.participants.set(socket.id, participant);
      sendCartesianPlaneState(room);
    });

    socket.on('cartesian-plane:clear', (data = {}) => {
      const room = cartesianPlaneSocketRooms.get(socket.id);
      if (!room || getCartesianPlaneRoom(data.roomId).id !== room.id) return;
      const user = getUserFromSocket(socket);
      if (!isElevated(user) && !getActiveSessionForApp(normalizeSessionApp(data.sessionApp || socketSessionApps.get(socket.id)))) return;
      room.participants.delete(socket.id);
      sendCartesianPlaneState(room);
    });
  }

  function getAlgebraTileRoom(roomId) {
    const id = `algebra-tiles-${cleanRoomId(roomId)}`;
    if (!algebraTileRooms.has(id)) algebraTileRooms.set(id, {
      id,
      mode: 'equation',
      exerciseId: 'x-plus-2-equals-5',
      promptExpression: '',
      tiles: []
    });
    return algebraTileRooms.get(id);
  }

  function registerAlgebraTileHandlers(socket) {
    socket.on('algebra-tiles:join', (data = {}) => {
      const room = getAlgebraTileRoom(data.roomId);
      const previousRoom = algebraTileSocketRooms.get(socket.id);
      if (previousRoom && previousRoom.id !== room.id) socket.leave(previousRoom.id);
      socket.join(room.id);
      algebraTileSocketRooms.set(socket.id, room);
      socket.emit('algebra-tiles:state', { roomId: room.id, mode: room.mode, exerciseId: room.exerciseId, promptExpression: room.promptExpression, tiles: room.tiles });
    });

    socket.on('algebra-tiles:mode', (data = {}) => {
      const user = getUserFromSocket(socket);
      if (!isElevated(user)) return;
      const room = getAlgebraTileRoom(data.roomId);
      if (algebraTileSocketRooms.get(socket.id) !== room) return;
      const mode = ['equation', 'systems', 'area', 'simplified'].includes(data.mode) ? data.mode : null;
      if (!mode) return;
      room.mode = mode;
      io.to(room.id).emit('algebra-tiles:state', { roomId: room.id, mode: room.mode, exerciseId: room.exerciseId, promptExpression: room.promptExpression, tiles: room.tiles });
    });

    socket.on('algebra-tiles:exercise', (data = {}) => {
      const user = getUserFromSocket(socket);
      if (!isElevated(user)) return;
      const room = getAlgebraTileRoom(data.roomId);
      if (algebraTileSocketRooms.get(socket.id) !== room) return;
      const exerciseId = sanitizeString(data.exerciseId, 100);
      if (!exerciseId) return;
      room.exerciseId = exerciseId;
      room.mode = data.mode === 'equation' ? 'equation' : 'area';
      room.tiles = [];
      io.to(room.id).emit('algebra-tiles:state', {
        roomId: room.id,
        mode: room.mode,
        exerciseId: room.exerciseId,
        promptExpression: room.promptExpression,
        tiles: room.tiles
      });
    });

    socket.on('algebra-tiles:prompt', (data = {}) => {
      const user = getUserFromSocket(socket);
      if (!isElevated(user)) return;
      const room = getAlgebraTileRoom(data.roomId);
      if (algebraTileSocketRooms.get(socket.id) !== room) return;
      room.promptExpression = String(data.promptExpression || '').slice(0, 10000);
      io.to(room.id).emit('algebra-tiles:state', { roomId: room.id, mode: room.mode, exerciseId: room.exerciseId, promptExpression: room.promptExpression, tiles: room.tiles });
    });

    socket.on('algebra-tiles:update', (data = {}) => {
      const room = getAlgebraTileRoom(data.roomId);
      if (algebraTileSocketRooms.get(socket.id) !== room || !Array.isArray(data.tiles)) return;
      const user = getUserFromSocket(socket);
      if (!isElevated(user) && !getActiveSessionForApp(normalizeSessionApp(data.sessionApp))) return;
      room.tiles = data.tiles.slice(0, 300).filter((tile) => tile && ['one', 'x', 'y', 'x2', 'xy', 'y2'].includes(tile.type)
        && (Number(tile.sign) === 1 || Number(tile.sign) === -1)
        && Number.isInteger(Number(tile.x)) && Number.isInteger(Number(tile.y)))
        .map((tile, index) => ({
          id: sanitizeString(tile.id, 80) || `tile-${index}`,
          type: tile.type,
          sign: Number(tile.sign),
          orientation: tile.orientation === 'vertical' ? 'vertical' : 'horizontal',
          x: Math.max(0, Math.min(500, Number(tile.x))),
          y: Math.max(0, Math.min(500, Number(tile.y))),
          ...(Number.isInteger(Number(tile.equationIndex)) ? { equationIndex: Math.max(0, Math.min(1, Number(tile.equationIndex))) } : {}),
          side: tile.side === 'right' ? 'right' : 'left'
        }));
      io.to(room.id).emit('algebra-tiles:state', { roomId: room.id, mode: room.mode, exerciseId: room.exerciseId, promptExpression: room.promptExpression, tiles: room.tiles });
    });

    socket.on('algebra-tiles:clear-room', (data = {}) => {
      const room = getAlgebraTileRoom(data.roomId);
      const user = getUserFromSocket(socket);
      if (algebraTileSocketRooms.get(socket.id) !== room || !isElevated(user)) {
        socket.emit('algebra-tiles:clear-room:ack', { requestId: data.requestId, ok: false, message: 'Only a teacher can clear the Algebra Tiles board.' });
        return;
      }
      room.tiles = [];
      io.to(room.id).emit('algebra-tiles:state', { roomId: room.id, mode: room.mode, exerciseId: room.exerciseId, promptExpression: room.promptExpression, tiles: room.tiles });
      socket.emit('algebra-tiles:clear-room:ack', { requestId: data.requestId, ok: true });
    });
  }

  function cleanColor(value) {
    const normalized = String(value || '').trim();
    return /^#[0-9a-fA-F]{6}$/.test(normalized) ? normalized : '';
  }

  function pushFeed(entry) {
    const record = {
      ...entry,
      at: Date.now()
    };

    activityFeed.unshift(record);
    if (activityFeed.length > 120) {
      activityFeed.pop();
    }

    monitorSockets.forEach((socket) => {
      if (!socket || !socket.connected) {
        monitorSockets.delete(socket);
        return;
      }

      socket.emit('geogebra:monitor:event', record);
    });
  }

  function clearActivityFeed() {
    activityFeed.length = 0;
  }

  function buildRoomSnapshot(room) {
    const objects = [];
    const members = [];

    room.state.forEach((value, name) => {
      const perm = room.perms.get(name);
      objects.push({
        name,
        cmd: value.cmd || '',
        value: Number.isFinite(value.value) ? value.value : null,
        x: Number.isFinite(value.x) ? value.x : null,
        y: Number.isFinite(value.y) ? value.y : null,
        owner: perm ? (perm.ownerName || perm.owner) : null,
        ownerId: perm ? (perm.ownerId || null) : null,
        editors: perm ? [...perm.editors] : [],
        editorNames: perm ? { ...(perm.editorNames || {}) } : {}
      });
    });

    room.membersMeta.forEach((member) => {
      members.push({
        socketId: member.socketId,
        userId: member.userId,
        displayName: member.displayName,
        color: member.color,
        role: member.role,
        roomId: member.roomId
      });
    });

    return {
      id: room.id,
      members: room.members.size,
      memberList: members,
      objects,
      objectCount: objects.length
    };
  }

  function buildMonitorSnapshot() {
    const roomsSnapshot = [...rooms.values()].map(buildRoomSnapshot).sort((a, b) => a.id.localeCompare(b.id));

    return {
      rooms: roomsSnapshot,
      feed: [...activityFeed]
    };
  }

  function broadcastMonitorSnapshot() {
    const snapshot = buildMonitorSnapshot();
    monitorSockets.forEach((socket) => {
      if (!socket || !socket.connected) {
        monitorSockets.delete(socket);
        return;
      }

      socket.emit('geogebra:monitor:snapshot', snapshot);
    });
  }

  function log(direction, event, from, to, payload) {
    if (typeof recordCommunication !== 'function') {
      return;
    }

    recordCommunication({
      app: 'geogebra',
      direction,
      event,
      from,
      to,
      payload
    });
  }

  function cleanRoomId(value) {
    const cleaned = sanitizeString(value || 'geogebra-default', 80);
    return cleaned || 'geogebra-default';
  }

  function normalizeSessionApp(value) {
    const app = sanitizeString(value || '', 80);
    return app === 'geogebra-collab' || getAppBySlug(app) ? app : 'geogebra-collab';
  }

  function cleanObjectName(value) {
    return sanitizeString(value || '', 120);
  }

  function getRoom(roomId) {
    const key = cleanRoomId(roomId);
    if (!rooms.has(key)) {
      rooms.set(key, {
        id: key,
        state: new Map(),
        perms: new Map(),
        sharedObjectNames: new Set(),
        members: new Set(),
        membersMeta: new Map()
      });
    }

    return rooms.get(key);
  }

  function bootstrapRoomFromLesson(room) {
    if (
      !room
      || room.members.size > 0
      || !geogebraLessonStore
      || typeof geogebraLessonStore.getByRoomId !== 'function'
    ) {
      return false;
    }

    const lesson = geogebraLessonStore.getByRoomId(room.id);
    if (!lesson || !lesson.state || typeof lesson.state !== 'object') {
      return false;
    }

    room.state.clear();
    room.perms.clear();

    Object.entries(lesson.state).forEach(([name, value]) => {
      const objectName = cleanObjectName(name);
      if (!objectName || !value || typeof value !== 'object') {
        return;
      }

      const cmd = sanitizeString(value.cmd, 3000) || '';
      const xml = typeof value.xml === 'string' ? value.xml : '';
      room.state.set(objectName, { cmd, xml });
    });

    Object.keys(lesson.state).forEach((name) => {
      const objectName = cleanObjectName(name);
      if (!objectName) {
        return;
      }

      const rawPerm = lesson.perms && lesson.perms[objectName];
      const owner = sanitizeString(rawPerm && rawPerm.owner, 120)
        || sanitizeString(lesson.createdBy, 120)
        || 'system';
      const editors = new Set(
        Array.isArray(rawPerm && rawPerm.editors)
          ? rawPerm.editors
            .map((entry) => sanitizeString(entry, 120))
            .filter(Boolean)
          : []
      );

      room.perms.set(objectName, { owner, ownerName: owner, ownerId: '', editors, editorNames: {} });
    });

    publishStateChange(room, 'lesson-bootstrap', {
      lessonId: lesson.id,
      by: lesson.createdBy || 'system',
      objectCount: room.state.size
    });

    return true;
  }

  function getUserFromSocket(socket) {
    const session = sessionManager.get(socket.sessionId);
    const role = String((session && session.role) || 'student').trim().toLowerCase() || 'student';
    const id = String((session && session.userId) || socket.userId || socket.sessionId || socket.id).trim();
    const displayName = sanitizeString(
      (session && (role === 'teacher' ? session.teacherAccount : session.username))
      || (session && session.displayName)
      || (socket && socket.user && socket.user.displayName)
      || (socket && socket.displayName)
      || id,
      80
    );

    return {
      id,
      role,
      sessionId: socket.sessionId,
      socketId: socket.id,
      displayName
    };
  }

  function isElevated(user) {
    return user && ELEVATED_ROLES.has(String(user.role || '').toLowerCase());
  }

  function buildUserAliases(room, user) {
    const aliases = new Set();
    if (!user) {
      return aliases;
    }

    if (user.displayName) {
      aliases.add(String(user.displayName));
    }
    if (user.id) {
      aliases.add(String(user.id));
    }

    const member = room && room.membersMeta && user.socketId ? room.membersMeta.get(user.socketId) : null;
    if (member) {
      if (member.displayName) {
        aliases.add(String(member.displayName));
      }
      if (member.userId) {
        aliases.add(String(member.userId));
      }
      if (member.socketId) {
        aliases.add(String(member.socketId));
      }
    }

    return aliases;
  }

  function canEdit(room, user, objectName) {
    if (!room || !user || !objectName) {
      return false;
    }

    if (!isElevated(user) && !getActiveSessionForApp(socketSessionApps.get(user.socketId))) return false;

    if (room.sharedObjectNames?.has(objectName)) return true;

    const perm = room.perms.get(objectName);
    if (!perm) {
      return true;
    }

    if (isElevated(user)) {
      return true;
    }

    if (perm.ownerId) {
      return perm.ownerId === user.id || perm.editors.has('*') || perm.editors.has(user.id);
    }

    const aliases = buildUserAliases(room, user);

    if ([...aliases].some((alias) => perm.owner === alias)) {
      return true;
    }

    if (perm.editors.has('*')) {
      return true;
    }

    return [...aliases].some((alias) => perm.editors.has(alias));
  }

  function buildPermissionsInfo(room) {
    const info = {};

    room.perms.forEach((perm, name) => {
      info[name] = {
        owner: perm.ownerName || perm.owner,
        ownerId: perm.ownerId || null,
        editors: [...perm.editors],
        editorNames: { ...(perm.editorNames || {}) }
      };
    });

    return info;
  }

  function updateMemberMeta(room, socket, patch = {}) {
    const current = room.membersMeta.get(socket.id) || {
      socketId: socket.id,
      userId: socket.userId || socket.sessionId || socket.id,
      displayName: patch.displayName || socket.userId || socket.sessionId || socket.id,
      color: patch.color || '',
      role: patch.role || 'student',
      roomId: room.id
    };

    const next = {
      ...current,
      ...patch,
      socketId: socket.id,
      roomId: room.id,
      color: cleanColor(patch.color) || current.color || '',
      displayName: sanitizeString(patch.displayName || current.displayName || current.userId || socket.id, 80) || current.displayName || current.userId || socket.id
    };

    room.membersMeta.set(socket.id, next);
    return next;
  }

  function buildInitState(room) {
    const entries = [];

    room.state.forEach((objectValue, name) => {
      const perm = room.perms.get(name);
      entries.push({
        name,
        cmd: objectValue.cmd || '',
        xml: objectValue.xml || '',
        value: Number.isFinite(objectValue.value) ? objectValue.value : null,
        x: Number.isFinite(objectValue.x) ? objectValue.x : null,
        y: Number.isFinite(objectValue.y) ? objectValue.y : null,
        owner: perm ? (perm.ownerName || perm.owner) : null,
        ownerId: perm ? (perm.ownerId || null) : null,
        editors: perm ? [...perm.editors] : [],
        editorNames: perm ? { ...(perm.editorNames || {}) } : {}
      });
    });

    return entries;
  }

  function sendPermissionsToSocket(room, socket, user) {
    const locked = [];
    room.perms.forEach((_, name) => {
      if (!canEdit(room, user, name)) {
        locked.push(name);
      }
    });

    const payload = {
      locked,
      info: buildPermissionsInfo(room)
    };

    socket.emit('geogebra:permissions', payload);
    log('out', 'geogebra:permissions', 'server', socket.id, {
      roomId: room.id,
      lockedCount: locked.length
    });
  }

  function broadcastPermissions(room) {
    room.members.forEach((memberSocket) => {
      if (!memberSocket || !memberSocket.connected) {
        room.members.delete(memberSocket);
        return;
      }

      sendPermissionsToSocket(room, memberSocket, getUserFromSocket(memberSocket));
    });
  }

  function publishStateChange(room, action, details = {}, actor = null) {
    const snapshot = buildRoomSnapshot(room);
    const payload = {
      roomId: room.id,
      action,
      ...details,
      snapshot
    };

    pushFeed(payload);
    broadcastMonitorSnapshot();
    recordSessionAction(room, action, details, actor);
  }

  function recordSessionAction(room, action, details, actor) {
    if (!actor || !actor.socket || !actor.user) return;
    const app = socketSessionApps.get(actor.socket.id) || 'geogebra-collab';
    const sessionId = getActiveSessionForApp(app);
    const session = sessionId ? getActiveSession(sessionId) : null;
    if (!session) return;

    const objectName = details.to || details.object || '';
    const objectValue = objectName ? room.state.get(objectName) : null;
    const permission = objectName ? room.perms.get(objectName) : null;
    const state = objectValue ? {
      name: objectName,
      cmd: objectValue.cmd || '',
      xml: objectValue.xml || '',
      value: Number.isFinite(objectValue.value) ? objectValue.value : null,
      x: Number.isFinite(objectValue.x) ? objectValue.x : null,
      y: Number.isFinite(objectValue.y) ? objectValue.y : null
    } : details.state || null;

    appendRecord(sessionId, 'events.jsonl', {
      event: 'geogebra.action',
      activity: session.metadata.activity || app,
      student: getActorDisplayName(room, actor.socket, actor.user),
      data: {
        roomId: room.id,
        action,
        object: details.object || details.from || objectName || null,
        to: details.to || null,
        target: details.targetName || null,
        state,
        objects: Array.isArray(details.objects) ? details.objects : undefined,
        access: permission ? {
          owner: permission.ownerName || permission.owner,
          editors: [...permission.editors],
          editorNames: { ...(permission.editorNames || {}) }
        } : undefined
      }
    });
  }

  function sendRollback(room, socket, objectName, reasonText) {
    const existing = room.state.get(objectName);
    if (existing) {
      socket.emit('geogebra:upsert', {
        name: objectName,
        cmd: existing.cmd || '',
        xml: existing.xml || '',
        value: Number.isFinite(existing.value) ? existing.value : null,
        x: Number.isFinite(existing.x) ? existing.x : null,
        y: Number.isFinite(existing.y) ? existing.y : null
      });
      log('out', 'geogebra:upsert', 'server', socket.id, {
        roomId: room.id,
        name: objectName,
        rollback: true
      });
    } else {
      socket.emit('geogebra:remove', { name: objectName });
      log('out', 'geogebra:remove', 'server', socket.id, {
        roomId: room.id,
        name: objectName,
        rollback: true
      });
    }

    socket.emit('geogebra:error', { message: reasonText || 'Απόρριψη αλλαγής.' });
    log('out', 'geogebra:error', 'server', socket.id, {
      roomId: room.id,
      name: objectName,
      message: reasonText || 'Απόρριψη αλλαγής.'
    });
  }

  function ensurePermissionEntry(room, name, ownerId, ownerName) {
    if (room.perms.has(name)) {
      return room.perms.get(name);
    }

    const perm = {
      owner: ownerId,
      ownerId,
      ownerName: ownerName || ownerId,
      editors: new Set(),
      editorNames: {}
    };

    room.perms.set(name, perm);
    return perm;
  }

  function emitToRoom(room, event, payload) {
    io.to(room.id).emit(event, payload);
    log('out', event, 'server', `room:${room.id}`, {
      roomId: room.id,
      ...payload
    });
  }

  function getActorDisplayName(room, socket, user) {
    const member = room.membersMeta.get(socket.id);
    return (member && member.displayName) || user.displayName || user.id;
  }

  function handleAdd(room, socket, user, data) {
    const name = cleanObjectName(data && data.name);
    if (!name) {
      return;
    }

    if (!isElevated(user) && !getActiveSessionForApp(socketSessionApps.get(socket.id))) return;

    if (room.state.has(name)) {
      handleUpdate(room, socket, user, data);
      return;
    }

    const cmd = sanitizeString(data && data.cmd, 3000);
    const xml = typeof (data && data.xml) === 'string' ? data.xml : '';
    const value = Number.isFinite(Number(data && data.value)) ? Number(data.value) : null;
    const x = Number.isFinite(Number(data && data.x)) ? Number(data.x) : null;
    const y = Number.isFinite(Number(data && data.y)) ? Number(data.y) : null;

    const member = room.membersMeta.get(socket.id);
    const ownerId = sanitizeString(user.id, 120) || 'system';
    const ownerName = sanitizeString((member && member.displayName) || user.displayName || ownerId, 80) || ownerId;

    room.state.set(name, {
      cmd,
      xml,
      value,
      x,
      y
    });

    room.perms.set(name, {
      owner: ownerName,
      ownerId,
      ownerName,
      editors: new Set([ownerId]),
      editorNames: { [ownerId]: ownerName }
    });

    emitToRoom(room, 'geogebra:upsert', { name, cmd, xml, value, x, y });
    broadcastPermissions(room);
    publishStateChange(room, 'add', {
      object: name,
      by: ownerName,
      cmd
    }, { socket, user });
  }

  function handleUpdate(room, socket, user, data) {
    const name = cleanObjectName(data && data.name);
    if (!name) {
      return;
    }

    if (!room.state.has(name)) {
      handleAdd(room, socket, user, data);
      return;
    }

    if (!canEdit(room, user, name)) {
      sendRollback(room, socket, name, 'Δεν έχεις δικαίωμα επεξεργασίας για αυτό το αντικείμενο.');
      return;
    }

    const previous = room.state.get(name);
    const hasPointCoords = Number.isFinite(Number(data && data.x)) && Number.isFinite(Number(data && data.y));
    const xml = hasPointCoords
      ? (previous.xml || '')
      : (typeof (data && data.xml) === 'string' ? data.xml : previous.xml || '');
    const cmd = hasPointCoords
      ? (previous.cmd || sanitizeString(data && data.cmd, 3000) || '')
      : (sanitizeString(data && data.cmd, 3000) || previous.cmd || '');
    const value = Number.isFinite(Number(data && data.value))
      ? Number(data.value)
      : (Number.isFinite(previous.value) ? previous.value : null);
    const x = Number.isFinite(Number(data && data.x))
      ? Number(data.x)
      : (Number.isFinite(previous.x) ? previous.x : null);
    const y = Number.isFinite(Number(data && data.y))
      ? Number(data.y)
      : (Number.isFinite(previous.y) ? previous.y : null);

    room.state.set(name, {
      cmd,
      xml,
      value,
      x,
      y
    });

    emitToRoom(room, 'geogebra:upsert', { name, cmd, xml, value, x, y });
    publishStateChange(room, 'update', {
      object: name,
      by: getActorDisplayName(room, socket, user),
      cmd
    }, { socket, user });
  }

  function handleRemove(room, socket, user, data) {
    const name = cleanObjectName(data && data.name);
    if (!name || !room.state.has(name)) {
      return;
    }

    if (!canEdit(room, user, name)) {
      sendRollback(room, socket, name, 'Δεν έχεις δικαίωμα διαγραφής για αυτό το αντικείμενο.');
      return;
    }

    const removedState = room.state.get(name);
    room.state.delete(name);
    room.perms.delete(name);

    emitToRoom(room, 'geogebra:remove', { name });
    broadcastPermissions(room);
    publishStateChange(room, 'remove', {
      object: name,
      by: getActorDisplayName(room, socket, user),
      state: removedState ? { name, ...removedState } : null
    }, { socket, user });
  }

  function handleRename(room, socket, user, data) {
    const from = cleanObjectName(data && data.name);
    const to = cleanObjectName(data && data.to);

    if (!from || !to || from === to || !room.state.has(from) || room.state.has(to)) {
      return;
    }

    if (!canEdit(room, user, from)) {
      sendRollback(room, socket, from, 'Δεν έχεις δικαίωμα μετονομασίας για αυτό το αντικείμενο.');
      return;
    }

    const value = room.state.get(from);
    room.state.delete(from);
    room.state.set(to, value);

    if (room.perms.has(from)) {
      const perm = room.perms.get(from);
      room.perms.delete(from);
      room.perms.set(to, perm);
    }

    emitToRoom(room, 'geogebra:rename', { from, to });
    broadcastPermissions(room);
    publishStateChange(room, 'rename', {
      object: from,
      to,
      by: getActorDisplayName(room, socket, user)
    }, { socket, user });
  }

  function handleClear(room, socket, user, data) {
    if (!room || !isElevated(user)) {
      socket.emit('geogebra:error', { message: 'Μόνο teacher/admin μπορεί να καθαρίσει το room.' });
      return;
    }

    const objectName = cleanObjectName(data && data.name);
    const removedNames = [];
    const removedObjects = [];

    if (objectName) {
      if (room.state.has(objectName)) {
        removedNames.push(objectName);
        removedObjects.push({ name: objectName, ...room.state.get(objectName) });
        room.state.delete(objectName);
        room.perms.delete(objectName);
      }
    } else {
      room.state.forEach((_, name) => {
        removedNames.push(name);
        removedObjects.push({ name, ...room.state.get(name) });
      });
      room.state.clear();
      room.perms.clear();
    }

    if (removedNames.length === 0) {
      socket.emit('geogebra:clear:ack', { requestId: data && data.requestId, ok: true });
      return;
    }

    removedNames.forEach((name) => {
      emitToRoom(room, 'geogebra:remove', { name });
    });
    emitToRoom(room, 'geogebra:clear', {
      roomId: room.id,
      name: objectName || null,
      cleared: removedNames
    });
    broadcastPermissions(room);
    publishStateChange(room, 'clear', {
      by: getActorDisplayName(room, socket, user),
      object: objectName || 'room',
      cleared: removedNames,
      objects: removedObjects
    }, { socket, user });
    socket.emit('geogebra:clear:ack', { requestId: data && data.requestId, ok: true });
  }

  function handleGrant(room, socket, user, data) {
    const name = cleanObjectName(data && data.name);
    const targetUserId = sanitizeString(data && data.userId, 120);
    const revoke = Boolean(data && data.revoke);

    if (!name || !targetUserId || !room.state.has(name)) {
      return;
    }

    if (!room.perms.has(name) && !isElevated(user)) {
      return;
    }

    const ownerId = user.id;
    const ownerName = getActorDisplayName(room, socket, user);
    const perm = ensurePermissionEntry(room, name, ownerId, ownerName);
    const actorAliases = buildUserAliases(room, user);
    const canGrant = isElevated(user)
      || (perm.ownerId ? perm.ownerId === user.id : [...actorAliases].some((alias) => perm.owner === alias));

    if (!canGrant) {
      socket.emit('geogebra:error', { message: 'Μόνο owner ή teacher/admin μπορεί να αλλάξει δικαιώματα.' });
      log('out', 'geogebra:error', 'server', socket.id, {
        roomId: room.id,
        name,
        message: 'Μόνο owner ή teacher/admin μπορεί να αλλάξει δικαιώματα.'
      });
      return;
    }

    const members = [...room.membersMeta.values()];
    const targetMember = members.find((member) => (
      member && (member.userId === targetUserId || member.socketId === targetUserId)
    )) || members.find((member) => member && member.displayName === targetUserId);

    const targetAliases = new Set();
    if (targetMember) {
      if (targetMember.userId) {
        targetAliases.add(targetMember.userId);
      }
      if (!perm.ownerId && targetMember.displayName) {
        targetAliases.add(targetMember.displayName);
      }
    } else {
      targetAliases.add(targetUserId);
    }

    if (revoke) {
      targetAliases.forEach((alias) => {
        perm.editors.delete(alias);
        if (perm.editorNames) {
          delete perm.editorNames[alias];
        }
      });
    } else {
      targetAliases.forEach((alias) => {
        if (alias !== perm.owner) {
          perm.editors.add(alias);
          if (targetMember && targetMember.userId === alias) {
            perm.editorNames = perm.editorNames || {};
            perm.editorNames[alias] = targetMember.displayName || alias;
          }
        }
      });
    }

    broadcastPermissions(room);
    publishStateChange(room, revoke ? 'revoke' : 'grant', {
      object: name,
      by: ownerName,
      targetUserId,
      targetName: targetMember && targetMember.displayName
    }, { socket, user });
  }

  function handleJoin(socket, data) {
    const roomId = cleanRoomId(data && data.roomId);
    const prevRoomId = socketRoom.get(socket.id);

    if (prevRoomId && prevRoomId !== roomId) {
      const prevRoom = getRoom(prevRoomId);
      prevRoom.members.delete(socket);
      socket.leave(prevRoomId);
    }

    socketRoom.set(socket.id, roomId);
    socketSessionApps.set(socket.id, normalizeSessionApp(data && data.sessionApp));
    socket.join(roomId);

    const room = getRoom(roomId);
    bootstrapRoomFromLesson(room);
    room.members.add(socket);

    const user = getUserFromSocket(socket);
    if (isElevated(user) && Array.isArray(data && data.sharedObjectNames)) {
      room.sharedObjectNames = new Set(data.sharedObjectNames.map(cleanObjectName).filter(Boolean));
      broadcastPermissions(room);
    }
    const member = updateMemberMeta(room, socket, {
      displayName: isElevated(user) ? user.displayName : data && data.displayName,
      color: data && data.color,
      role: user.role,
      userId: user.id
    });

    publishStateChange(room, 'join', {
      by: member.displayName,
      role: user.role,
      userId: user.id
    }, { socket, user });

    socket.emit('geogebra:init', {
      me: {
        id: member.displayName,
        role: user.role,
        displayName: member.displayName,
        color: member.color
      },
      state: buildInitState(room)
    });

    log('out', 'geogebra:init', 'server', socket.id, {
      roomId,
      objectCount: room.state.size
    });

    sendPermissionsToSocket(room, socket, user);
  }

  function routeEvent(socket, eventName, payload, handler) {
    socket.on(eventName, (data) => {
      const requestedRoomId = cleanRoomId(data && data.roomId);
      const joinedRoomId = socketRoom.get(socket.id);
      const currentRoomId = requestedRoomId || joinedRoomId;
      if (!currentRoomId) {
        return;
      }

      if (!joinedRoomId || joinedRoomId !== currentRoomId) {
        handleJoin(socket, { roomId: currentRoomId });
      }

      const room = getRoom(currentRoomId);
      const user = getUserFromSocket(socket);

      log('in', eventName, socket.id, 'server', {
        roomId: room.id,
        payload
      });

      handler(room, socket, user, data || {});
    });
  }

  function registerSocketHandlers(socket) {
    registerAlgebraTileHandlers(socket);
    registerNumberLineHandlers(socket);
    registerCartesianPlaneHandlers(socket);
    registerVennHandlers(socket);
    registerOptionsGridHandlers(socket);
    registerPlacementBoardHandlers(socket);
    registerInputGridHandlers(socket);
    socket.on(ROOM_EVENT, (data) => {
      handleJoin(socket, data || {});
    });

    socket.on('geogebra:monitor:join', () => {
      monitorSockets.add(socket);
      socket.emit('geogebra:monitor:snapshot', buildMonitorSnapshot());
    });

    socket.on('geogebra:monitor:leave', () => {
      monitorSockets.delete(socket);
    });

    socket.on('geogebra:monitor:clear-feed', () => {
      const user = getUserFromSocket(socket);
      if (!isElevated(user)) {
        socket.emit('geogebra:error', { message: 'Μόνο teacher/admin μπορεί να καθαρίσει το monitor feed.' });
        return;
      }

      clearActivityFeed();
      broadcastMonitorSnapshot();
    });

    socket.on('geogebra:identity', (data) => {
      const roomId = socketRoom.get(socket.id);
      if (!roomId) {
        return;
      }

      const room = getRoom(roomId);
      const user = getUserFromSocket(socket);
      const member = updateMemberMeta(room, socket, {
        displayName: isElevated(user) ? user.displayName : data && data.displayName,
        color: data && data.color
      });

      publishStateChange(room, 'identity', {
        by: member.displayName,
        userId: member.userId
      }, { socket, user });
    });

    routeEvent(socket, 'geogebra:add', 'add', handleAdd);
    routeEvent(socket, 'geogebra:update', 'update', handleUpdate);
    routeEvent(socket, 'geogebra:remove', 'remove', handleRemove);
    routeEvent(socket, 'geogebra:clear', 'clear', handleClear);
    routeEvent(socket, 'geogebra:rename', 'rename', handleRename);
    routeEvent(socket, 'geogebra:grant', 'grant', handleGrant);

    socket.on('disconnect', () => {
      const roomId = socketRoom.get(socket.id);
      socketRoom.delete(socket.id);
      socketSessionApps.delete(socket.id);
      algebraTileSocketRooms.delete(socket.id);
      vennSocketRooms.delete(socket.id);
      const optionsRoom = optionsGridSocketRooms.get(socket.id);
      optionsGridSocketRooms.delete(socket.id);
      if (optionsRoom) {
        delete optionsRoom.selections[socket.id];
        sendOptionsGridState(optionsRoom);
      }
      placementBoardSocketRooms.delete(socket.id);
      const inputGridRoom = inputGridSocketRooms.get(socket.id);
      inputGridSocketRooms.delete(socket.id);
      if (inputGridRoom) {
        inputGridRoom.teacherSockets.delete(socket);
        delete inputGridRoom.answers[socket.id];
        sendInputGridState(inputGridRoom);
      }
      monitorSockets.delete(socket);

      if (!roomId) {
        const numberLineRoom = numberLineSocketRooms.get(socket.id);
        if (numberLineRoom) {
          numberLineRoom.marks.delete(socket.id);
          numberLineSocketRooms.delete(socket.id);
          sendNumberLineState(numberLineRoom);
        }
        const cartesianPlaneRoom = cartesianPlaneSocketRooms.get(socket.id);
        if (cartesianPlaneRoom) {
          cartesianPlaneRoom.participants.delete(socket.id);
          cartesianPlaneSocketRooms.delete(socket.id);
          sendCartesianPlaneState(cartesianPlaneRoom);
        }
        return;
      }

      const room = getRoom(roomId);
      room.members.delete(socket);
      room.membersMeta.delete(socket.id);

      const numberLineRoom = numberLineSocketRooms.get(socket.id);
      if (numberLineRoom) {
        numberLineRoom.marks.delete(socket.id);
        numberLineSocketRooms.delete(socket.id);
        sendNumberLineState(numberLineRoom);
      }
      const cartesianPlaneRoom = cartesianPlaneSocketRooms.get(socket.id);
      if (cartesianPlaneRoom) {
        cartesianPlaneRoom.participants.delete(socket.id);
        cartesianPlaneSocketRooms.delete(socket.id);
        sendCartesianPlaneState(cartesianPlaneRoom);
      }
    });
  }

  return {
    registerSocketHandlers,
    canEdit
  };
}

module.exports = initGeogebraCollab;
