function EEG = read_experiment(filename)
% Open the simulator's standalone SET or the recording.set inside an
% unpacked experiment. Start EEGLAB first and put this function on the path.
%
% EEG = read_experiment('recording.set');
% plot(EEG.times / 1000, EEG.data(1, :))
% xlabel('Seconds')
% ylabel('Fp1 (microvolts)')
%
% EEG.data holds the mixed recording in microvolts before processing.
% EEGLAB can convert to single precision on import. To inspect the exact
% stored doubles directly in MATLAB, use s = load(filename, '-mat');
% mix = s.EEG.data;
% EEG.event latency uses one-based samples. Duration is in samples.
% For exact zero-based indices and original Unicode labels in a package,
% see events.json. SET represents non-BMP characters as \u{...}.

[folder, base, ext] = fileparts(char(filename));
if isempty(folder)
    folder = pwd;
end
EEG = pop_loadset('filename', [base ext], 'filepath', folder);
EEG = eeg_checkset(EEG);
assert(EEG.trials == 1 && EEG.srate == 256 && EEG.nbchan == 19)
fprintf('%d channels, %d samples, %d events\n', EEG.nbchan, EEG.pnts, numel(EEG.event))
if ~isempty(EEG.event)
    onsetSeconds = ([EEG.event.latency] - 1) / EEG.srate;
    disp(onsetSeconds(1:min(5, end)))
end
end
