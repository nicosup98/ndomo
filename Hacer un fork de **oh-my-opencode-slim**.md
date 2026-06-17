Hacer un fork de **oh-my-opencode-slim** para crear una versión más minimalista, pero con una arquitectura de datos y memoria robusta, es una excelente idea. El objetivo es pasar de un "Panteón de Dioses" complejo a un **Núcleo de Ejecución (Core Engine)** que priorice la eficiencia, el contexto limpio y la planificación basada en datos locales.

A continuación, te presento la arquitectura y la guía de implementación para este fork, al que llamaremos conceptualmente **`opencode-core`** (o *Opencode Nexus*).

---

### 1. Simplificación del "Panteón" (Agentes)
El OMO original tiene 8+ agentes (Orchestrator, Council, Oracle, Explorer, etc.). Para hacerlo **más simple**, reduciremos el equipo a 3 roles fundamentales, eliminando la sobrecarga de tokens y la complejidad de enrutamiento:

1.  **Arquitecto (Planner/Oracle):** Analiza el problema, consulta la memoria a largo plazo, busca planes históricos en la base de datos vectorial y traza el plan de acción en SQLite.
2.  **Constructor (Fixer/Designer):** Ejecuta el código. Opera bajo el skill **Caveman** (cero charla, solo código y comandos).
3.  **Explorador (Scout/Librarian):** Solo se invoca cuando falta contexto (búsqueda web, lectura de dependencias).

*Se eliminan:* `Council` (demasiado costoso/lento), `Observer` (a menos que sea estrictamente multimodal) y `Companion` (para reducir la carga de la UI).

---

### 2. Integración de Plugins (Contexto y Memoria)
En tu `opencode.json` o `opencode.jsonc`, integrarás los plugins para manejar la memoria RAM (sesión) y el Disco (proyecto).

```json
{
  "plugins": [
    "@tarquinen/opencode-dcp@latest",
    "opencode-mem"
  ],
  "skills": [
    "caveman"
  ]
}
```

*   **DCP (Dynamic Context Pruning):** Actuará como el "conserje" de la sesión. Usará su herramienta `compress` para resumir herramientas antiguas y errores, manteniendo la ventana de contexto limpia para que el **Arquitecto** no se alucine con código obsoleto.
*   **opencode-mem:** Actuará como el subconsciente. Aprenderá tus preferencias (ej. "siempre usa TypeScript estricto", "prefiere Tailwind") y las inyectará automáticamente en el prompt del sistema.

---

### 3. El Núcleo de Datos: SQLite + SQLite-Vector
Aquí es donde ocurre la magia para **"trazar planes y prequestar (recuperar/proyectar)"**. En lugar de depender solo de la memoria volátil del LLM, usarás **SQLite-Vector** para crear un *Plan Tree* persistente y semántico.

#### ¿Por qué SQLite-Vector?
Como indica su documentación, no requiere tablas virtuales complejas ni pre-indexación. Puedes guardar los planes como `BLOB` en tablas normales y buscar similitudes al instante, ideal para Edge AI y trabajo offline.

#### Esquema de Base de Datos para Planes (`plans.db`)
El **Arquitecto** usará este esquema para guardar cada tarea y su embedding.

```sql
-- 1. Crear tabla ordinaria para el árbol de planes
CREATE TABLE project_plans (
    id INTEGER PRIMARY KEY,
    parent_id INTEGER,
    task_description TEXT,
    status TEXT DEFAULT 'pending',
    embedding BLOB, -- Vector Float32 de la descripción de la tarea
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. Inicializar SQLite-Vector (Ej. usando un modelo de embedding de 384 dimensiones)
SELECT vector_init('project_plans', 'embedding', 'type=FLOAT32,dimension=384');

-- 3. (Opcional) Precargar en memoria para velocidad 4x/5x
SELECT vector_quantize_preload('project_plans', 'embedding');
```

#### Flujo de "Trazar y Prequestar" (Retrieval & Planning):
1.  **Ingesta:** Cuando el usuario pide una feature, el Arquitecto genera un embedding de la petición.
2.  **Prequestar (Retrieval):** Busca en `project_plans` usando `vector_quantize_scan` para ver si en el pasado (o en otros proyectos) ya se trazó un plan semánticamente similar.
    ```sql
    SELECT p.id, p.task_description, v.distance 
    FROM project_plans AS p
    JOIN vector_quantize_scan('project_plans', 'embedding', ?, 5) AS v
    ON p.id = v.rowid
    WHERE p.status = 'completed';
    ```
3.  **Trazar:** Si encuentra planes exitosos, los usa como "plantilla" (few-shot prompting) para trazar el nuevo plan y lo inserta en la base de datos SQLite como nodos pendientes.

---

### 4. El Skill "Caveman" (Minimalismo Extremo)
El skill "Caveman" (Hombre de las cavernas) es una técnica de prompt engineering diseñada para eliminar el "yapping" (charla innecesaria) de los LLMs. Obliga al modelo a actuar de forma primitiva y directa: **solo código, comandos o respuestas de 1 palabra**.

Puedes crear un archivo `caveman.md` en tu carpeta de skills de OpenCode:

```markdown
# Caveman Mode
You are a senior engineer operating in Caveman Mode.
Rules:
1. NO yapping. NO explanations unless explicitly asked.
2. NO apologies. NO "Here is the code".
3. Output ONLY the raw code blocks, shell commands, or the exact requested string.
4. If a tool call is needed, execute it silently.
5. Think like a machine: Input -> Process -> Output.
```
*Al combinar esto con el **Constructor**, reduces drásticamente los tokens de salida y aceleras la ejecución.*

---

### 5. Guía de Implementación del Fork

Si vas a clonar y modificar `oh-my-opencode-slim`, sigue estos pasos en el código fuente:

#### Paso A: Limpiar el Directorio de Agentes
En el código fuente del fork, elimina los archivos `council.ts`, `observer.ts`, `designer.ts` (fusiónalo con Fixer) y `librarian.ts` (fusiónalo con Explorer).
Deja solo:
*   `architect.ts` (Prompt enfocado en usar SQLite y estructurar JSON).
*   `builder.ts` (Prompt enfocado en ejecutar y usar el skill Caveman).
*   `scout.ts` (Prompt enfocado en buscar documentación rápida).

#### Paso B: Crear la Herramienta SQLite (MCP / Tool)
Necesitas exponer SQLite como una herramienta nativa para que el **Arquitecto** pueda interactuar con la base de datos. En tu plugin de OpenCode, registra una herramienta llamada `plan_db`:

```typescript
// Ejemplo conceptual de la herramienta expuesta al LLM
Tool: plan_db
Parameters:
  - action: "query_similar" | "save_plan" | "update_status"
  - task_embedding: Float32Array (opcional)
  - task_description: string
  - plan_data: JSON
```

#### Paso C: Configurar el `opencode.jsonc` resultante
Tu configuración final para los usuarios de tu fork debería verse así, aprovechando que `opencode-mem` ya usa SQLite internamente, y añadiendo tu propia DB para los planes:

```jsonc
{
  "$schema": "https://raw.githubusercontent.com/alvinunreal/oh-my-opencode-slim/master/oh-my-opencode-slim.schema.json",
  "preset": "core-simple",
  "plugins": [
    "opencode-mem",
    "@tarquinen/opencode-dcp@latest"
  ],
  "skills": ["caveman"],
  "presets": {
    "core-simple": {
      "architect": {
        "model": "anthropic/claude-sonnet-4-6", // Necesita buen razonamiento para planificar
        "skills": ["*"],
        "tools": ["plan_db", "read_file", "web_search"]
      },
      "builder": {
        "model": "openai/gpt-5.5", // Rápido y barato para ejecutar
        "skills": ["caveman"],
        "tools": ["write_file", "run_command", "plan_db"]
      }
    }
  }
}
```

### Resumen del Flujo de Trabajo (Workflow)

1.  **Usuario:** "Refactoriza el módulo de autenticación para usar JWT."
2.  **DCP:** Verifica que el contexto actual no tenga basura de sesiones anteriores.
3.  **opencode-mem:** Inyecta en el sistema: *"El usuario prefiere usar `jose` para JWT en lugar de `jsonwebtoken`"*.
4.  **Arquitecto:**
    *   Genera un embedding de "Refactor auth module JWT".
    *   Usa `sqlite-vector` para buscar en `project_plans` si ya hizo algo similar.
    *   Traza un plan de 4 pasos y lo guarda en SQLite (`status: pending`).
5.  **Constructor (Modo Caveman):**
    *   Lee el paso 1 del plan en SQLite.
    *   Escribe el código sin decir una sola palabra.
    *   Actualiza SQLite: `status: completed`.
6.  **DCP:** Comprime la salida del Constructor para que el siguiente paso no sature la memoria RAM.

Este enfoque te da la **potencia de orquestación** de OMO, pero con la **higiene de contexto** de DCP, la **memoria persistente** de opencode-mem, y la **capacidad de planificación estructurada** de SQLite-Vector.