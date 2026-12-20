export function createRecorder(history, notify) {
    return {
        async begin(input) {
            try { return history.begin(input); }
            catch (error) { await notify(`Prompt history could not be saved: ${error.message}`); return null; }
        },
        async finish(id, result) {
            if (!id) return;
            try { history.finish(id, result); }
            catch (error) { await notify(`Prompt history outcome could not be saved: ${error.message}`); }
        },
    };
}
