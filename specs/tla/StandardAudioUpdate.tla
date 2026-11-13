------------------------ MODULE StandardAudioUpdate ------------------------
EXTENDS Naturals

\* session/standard_audio.rs commits mh.json/document/recovery through the
\* existing journal. This model checks the decision to reuse a compiled scene,
\* the Studio's equivalent-frame revision update, and export audio binding.
\* Builder certification is conservative: config imports/assets/workers and
\* custom Vite configurations require compilation. Source/media identities are
\* checked again before commit; full durable writes are RecoveryJournal's scope.
\* A generation is immutable compiled output, not an audio-parameter revision.
\* An export freezes document parameters even when later edits reuse its build.
\* One external source write may interleave with two audio edits. Source rebuild
\* activation, browser frame work and export cleanup are covered by their own
\* models; there is no claim about I/O timings or arbitrary author dependencies.

CONSTANTS ReadsConfig, Mutation
ASSUME /\ ReadsConfig \in BOOLEAN
       /\ Mutation \in {"none", "unsafe-reuse", "built-audio", "repaint", "skip-source"}

VARIABLES source, baseSource, pending, edits, audio, generation, builtAudio,
          observed, frameGeneration, frameAudio, redraws, badCommit,
          exporting, exportAudio, exportBuiltAudio, pcm
vars == <<source, baseSource, pending, edits, audio, generation, builtAudio,
          observed, frameGeneration, frameAudio, redraws, badCommit,
          exporting, exportAudio, exportBuiltAudio, pcm>>
Reuse == ~ReadsConfig \/ Mutation = "unsafe-reuse"

Init ==
  /\ source = 0 /\ baseSource = 0 /\ pending = FALSE /\ edits = 0
  /\ audio = 0 /\ generation = 0 /\ builtAudio = 0
  /\ observed = 0 /\ frameGeneration = 0 /\ frameAudio = 0 /\ redraws = 0
  /\ badCommit = FALSE /\ exporting = "idle"
  /\ exportAudio = 0 /\ exportBuiltAudio = 0 /\ pcm = 0

SourceWrite ==
  /\ source = 0 /\ source' = 1
  /\ UNCHANGED <<baseSource, pending, edits, audio, generation, builtAudio,
       observed, frameGeneration, frameAudio, redraws, badCommit,
       exporting, exportAudio, exportBuiltAudio, pcm>>

BeginEdit ==
  /\ ~pending /\ edits < 2 /\ source = 0
  /\ pending' = TRUE /\ baseSource' = source
  /\ UNCHANGED <<source, edits, audio, generation, builtAudio, observed,
       frameGeneration, frameAudio, redraws, badCommit,
       exporting, exportAudio, exportBuiltAudio, pcm>>

CommitEdit ==
  /\ pending /\ (source = baseSource \/ Mutation = "skip-source")
  /\ pending' = FALSE /\ edits' = edits + 1 /\ audio' = audio + 1
  /\ generation' = IF Reuse THEN generation ELSE generation + 1
  /\ builtAudio' = IF Reuse THEN builtAudio ELSE audio + 1
  /\ badCommit' = (badCommit \/ source # baseSource)
  /\ UNCHANGED <<source, baseSource, observed, frameGeneration, frameAudio,
       redraws, exporting, exportAudio, exportBuiltAudio, pcm>>

RejectEdit ==
  /\ pending /\ source # baseSource /\ pending' = FALSE
  /\ UNCHANGED <<source, baseSource, edits, audio, generation, builtAudio,
       observed, frameGeneration, frameAudio, redraws, badCommit,
       exporting, exportAudio, exportBuiltAudio, pcm>>

AcceptView ==
  /\ observed < audio /\ observed' = audio
  /\ frameGeneration' = generation
  /\ frameAudio' = IF Reuse THEN frameAudio ELSE builtAudio
  /\ redraws' = IF ~Reuse \/ Mutation = "repaint" THEN redraws + 1 ELSE redraws
  /\ UNCHANGED <<source, baseSource, pending, edits, audio, generation,
       builtAudio, badCommit, exporting, exportAudio, exportBuiltAudio, pcm>>

StartExport ==
  /\ exporting = "idle" /\ source = 0
  /\ exporting' = "bound" /\ exportAudio' = audio
  /\ exportBuiltAudio' = builtAudio
  /\ UNCHANGED <<source, baseSource, pending, edits, audio, generation,
       builtAudio, observed, frameGeneration, frameAudio, redraws, badCommit, pcm>>

RenderAudio ==
  /\ exporting = "bound" /\ exporting' = "done"
  /\ pcm' = IF Mutation = "built-audio" THEN exportBuiltAudio ELSE exportAudio
  /\ UNCHANGED <<source, baseSource, pending, edits, audio, generation,
       builtAudio, observed, frameGeneration, frameAudio, redraws, badCommit,
       exportAudio, exportBuiltAudio>>

Next == SourceWrite \/ BeginEdit \/ CommitEdit \/ RejectEdit \/ AcceptView
        \/ StartExport \/ RenderAudio
Spec == Init /\ [][Next]_vars

TypeOK == /\ source \in 0..1 /\ baseSource \in 0..1 /\ pending \in BOOLEAN
          /\ edits \in 0..2 /\ audio = edits /\ generation \in 0..2
          /\ builtAudio \in 0..2 /\ observed \in 0..audio
          /\ frameGeneration \in 0..generation /\ frameAudio \in 0..2
          /\ redraws \in 0..2 /\ badCommit \in BOOLEAN
          /\ exporting \in {"idle", "bound", "done"}
          /\ exportAudio \in 0..2 /\ exportBuiltAudio \in 0..2 /\ pcm \in 0..2
SourceChecked == ~badCommit
ConfigDependentFrameCurrent == ReadsConfig /\ observed = audio => frameAudio = audio
IndependentSceneRetained == ~ReadsConfig => generation = 0 /\ redraws = 0
ExportUsesFrozenAudio == exporting = "done" => pcm = exportAudio
=============================================================================
