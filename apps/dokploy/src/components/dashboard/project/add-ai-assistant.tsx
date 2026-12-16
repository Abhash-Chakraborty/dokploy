import { TemplateGenerator } from "~/components/dashboard/project/ai/template-generator";
import { usePermissions } from "~/hooks/use-permissions";

interface Props {
	environmentId: string;
	projectName?: string;
}

export const AddAiAssistant = ({ environmentId }: Props) => {
	const { data: permissions } = usePermissions();

	if (!permissions?.ai.read) return null;

	return <TemplateGenerator environmentId={environmentId} />;
};
