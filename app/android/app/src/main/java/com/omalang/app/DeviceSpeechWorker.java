package com.omalang.app;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;

final class DeviceSpeechWorker {
    interface Queue {
        void post(Object owner, Runnable action);
        void remove(Object owner);
        void quitSafely();
        boolean isAlive();
    }

    interface Start {
        Queue worker();
    }

    interface ExitCheck {
        void schedule(Runnable check);
    }

    final class Session implements Executor {
        private final List<Runnable> waiting = new ArrayList<>();
        private boolean closed;

        @Override public void execute(Runnable action) {
            synchronized (DeviceSpeechWorker.this) {
                if (closed) return;
                if (retiring) waiting.add(action);
                else queue.post(this, action);
            }
        }

        void close(Runnable shutdown) {
            synchronized (DeviceSpeechWorker.this) {
                if (closed) return;
                closed = true;
                sessions.remove(this);
                waiting.clear();
                if (retiring) return;

                queue.remove(this);
                if (sessions.isEmpty()) {
                    Queue previous = queue;
                    retiring = true;
                    previous.post(null, () -> {
                        try {
                            shutdown.run();
                        } finally {
                            previous.quitSafely();
                            checkExit.schedule(DeviceSpeechWorker.this::retired);
                        }
                    });
                } else {
                    queue.post(null, shutdown);
                }
            }
        }
    }

    private final Start start;
    private final ExitCheck checkExit;
    private final List<Session> sessions = new ArrayList<>();
    private Queue queue;
    private boolean retiring;

    DeviceSpeechWorker(Start start, ExitCheck checkExit) {
        this.start = start;
        this.checkExit = checkExit;
    }

    synchronized Session open() {
        if (queue == null) queue = start.worker();
        Session session = new Session();
        sessions.add(session);
        return session;
    }

    private synchronized void retired() {
        // Android can run this check before the retiring looper actually exits.
        if (queue.isAlive()) {
            checkExit.schedule(this::retired);
            return;
        }
        queue = null;
        retiring = false;
        if (sessions.isEmpty()) return;
        queue = start.worker();
        for (Session session : sessions) {
            for (Runnable action : session.waiting) queue.post(session, action);
            session.waiting.clear();
        }
    }
}
