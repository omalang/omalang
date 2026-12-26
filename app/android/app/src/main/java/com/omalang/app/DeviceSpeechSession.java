package com.omalang.app;

import java.util.List;
import java.util.concurrent.Executor;

final class DeviceSpeechSession {
    interface Engine extends DeviceSpeechController.Engine {
        void start();
        void attach(Callbacks callbacks);
        void detach();
        void shutdown();
        List<DeviceSpeechVoices.Candidate> voices();
    }

    interface EngineFactory {
        Engine create(Executor worker);
    }

    interface Callbacks {
        void restarting();
        void initialized(boolean success);
        void finished(String id, String error);
    }

    private final DeviceSpeechWorker.Session worker;
    private final Engine engine;
    private final DeviceSpeechController controller;
    private final DeviceSpeechDiscovery discovery;

    DeviceSpeechSession(DeviceSpeechWorker processWorker, EngineFactory engineFactory,
            DeviceSpeechController.Watchdog speechDeadline, DeviceSpeechController.Watchdog voiceDeadline,
            Runnable ready) {
        worker = processWorker.open();
        engine = engineFactory.create(worker);
        controller = new DeviceSpeechController(engine, worker, speechDeadline);
        discovery = new DeviceSpeechDiscovery(controller::inspect, voiceDeadline, engine::voices, ready);
        engine.attach(new Callbacks() {
            @Override public void restarting() { discovery.restarting(); }

            @Override public void initialized(boolean success) {
                if (!success) controller.initFailed();
                discovery.initialized(success);
            }

            @Override public void finished(String id, String error) { controller.finished(id, error); }
        });
        controller.inspect(engine::start);
    }

    void voices(String lang, DeviceSpeechDiscovery.Reply reply) {
        discovery.voices(lang, reply);
    }

    void speak(String text, String lang, String name, DeviceSpeechController.Reply reply) {
        controller.speak(text, lang, name, reply);
    }

    void stop(DeviceSpeechController.Reply reply) {
        controller.stop(reply);
    }

    void resume() {
        discovery.clearCache();
        controller.resume();
    }

    void close() {
        engine.detach();
        discovery.close();
        controller.close();
        worker.close(engine::shutdown);
    }
}
