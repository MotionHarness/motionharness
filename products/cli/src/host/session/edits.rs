use super::*;

pub(super) struct BakeProgress<'a>(pub &'a std::sync::Mutex<Option<Value>>);
impl Drop for BakeProgress<'_> {
    fn drop(&mut self) {
        *self.0.lock().unwrap() = None;
    }
}

impl Session {
    pub(super) async fn current_runtime(&self, active: &Active) -> Result<()> {
        if let Some(error) = self.error.read().await.as_ref() {
            bail!("Current source is not runnable: {error}");
        }
        if active.state["sourceRevision"].as_u64()
                != Some(self.source_epoch.load(Ordering::SeqCst))
            || !active.snapshot.matches_workspace(&self.root)?
        {
            bail!("Workspace source changed; prepare the current source before retrying");
        }
        Ok(())
    }
    pub(super) async fn authored_edit(
        &self,
        active: &Active,
        operation: &str,
        input: &Value,
    ) -> Result<Value> {
        self.current_runtime(active).await?;
        if input["expectedBuildId"] != active.state["buildId"]
            || input["expectedRevision"] != active.state["document"]["revision"]
        {
            bail!("Component edit version changed; inspect again");
        }
        if operation == "bake" {
            let times =
                domain::bake::plan(&active.state["document"], &active.state["schema"], input)?;
            *self.bake_operation.lock().unwrap() = Some(
                json!({"phase":"sampling","buildId":active.state["buildId"],"revision":active.state["document"]["revision"],"targets":input["targets"],"frames":times.len()}),
            );
            let sampled = self
                .execute_runtime(
                    &active.state,
                    &active.state["document"],
                    RuntimeOperation::Bake(input),
                )
                .await?;
            domain::bake::apply(
                &active.state["document"],
                &active.state["schema"],
                input,
                &sampled["bakedSamples"],
            )
        } else {
            let operations = if operation == "component/action" {
                self.execute_runtime(
                    &active.state,
                    &active.state["document"],
                    RuntimeOperation::Action(input),
                )
                .await?["actionOperations"]
                    .clone()
            } else {
                input["operations"].clone()
            };
            let control = if operation == "component/control" {
                Some(
                    input["control"]
                        .as_str()
                        .context("A declared component control is required")?,
                )
            } else {
                None
            };
            domain::component::apply(
                &active.state["document"],
                &active.state["schema"],
                input,
                &operations,
                control,
            )
        }
    }
}
